#include "../include/poser/core/game_tasks.h"
#include <algorithm>

namespace poser {
thread_local GameTasks *GameTasks::current = nullptr;
GameTasks &GameThreadTasks() {
  // Runtime shutdown closes admission explicitly, never in DLL loader teardown.
  static auto *tasks = new GameTasks;
  return *tasks;
}
GameTasks::Ticket GameTasks::submit(std::function<void()> work, std::chrono::milliseconds maxAge) {
  auto job = std::make_shared<Job>(std::move(work),maxAge);
  std::lock_guard<std::mutex> lock(mutex);
  // Remove timed-out tickets even when no game callback has drained the queue.
  pending.erase(std::remove_if(pending.begin(),pending.end(),[](const Ticket &ticket) {
    std::lock_guard<std::mutex> lock(ticket->mutex);
    return ticket->state==State::Cancelled;
  }),pending.end());
  if (closed || pending.size() >= 64) {
    job->state = State::Cancelled;
    job->work = {};
  } else pending.push_back(job);
  return job;
}
bool GameTasks::cancel(const Ticket &job) {
  std::lock_guard<std::mutex> lock(job->mutex);
  if (job->state != State::Pending) return false;
  job->state = State::Cancelled;
  job->work = {};
  job->changed.notify_all();
  return true;
}
GameTasks::State GameTasks::wait(const Ticket &job, std::chrono::milliseconds timeout) {
  std::unique_lock<std::mutex> lock(job->mutex);
  auto finished = [&] { return job->state != State::Pending && job->state != State::Running; };
  if (!job->changed.wait_for(lock, timeout, finished)) {
    if (job->state == State::Pending) {
      job->state = State::Cancelled;
      job->work = {};
      job->changed.notify_all();
    } else job->changed.wait(lock, finished);
  }
  return job->state;
}
bool GameTasks::executing() const { return current == this; }
void GameTasks::drain(unsigned limit) {
  if (executing()) return;
  struct Scope {
    GameTasks *previous;
    explicit Scope(GameTasks *owner) : previous(current) { current = owner; }
    ~Scope() { current = previous; }
  } scope(this);
  for (unsigned n = 0; n < limit; ++n) {
    Ticket job;
    {
      std::lock_guard<std::mutex> lock(mutex);
      if (closed || pending.empty()) break;
      job = pending.front(); pending.pop_front();
    }
    {
      std::lock_guard<std::mutex> lock(job->mutex);
      if (job->state != State::Pending) continue;
      if(std::chrono::steady_clock::now()>=job->deadline) {
        job->state=State::Cancelled;job->work={};job->changed.notify_all();continue;
      }
      job->state = State::Running;
    }
    std::exception_ptr error;
    try { job->work(); } catch (...) { error = std::current_exception(); }
    {
      std::lock_guard<std::mutex> lock(job->mutex);
      job->error = error;
      job->state = error ? State::Failed : State::Completed;
      job->work = {};
    }
    job->changed.notify_all();
  }
}
void GameTasks::close() {
  std::deque<Ticket> abandoned;
  {
    std::lock_guard<std::mutex> lock(mutex);
    closed = true; abandoned.swap(pending);
  }
  for (const auto &job : abandoned) cancel(job);
}
}
