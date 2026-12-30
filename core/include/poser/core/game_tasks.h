#pragma once
#include <chrono>
#include <condition_variable>
#include <deque>
#include <exception>
#include <functional>
#include <memory>
#include <mutex>

namespace poser {
// Owned jobs never capture a socket or a caller's stack. A queued job can be
// cancelled; once started, waiters join it before reusing borrowed UI state.
class GameTasks {
public:
  enum class State { Pending, Running, Completed, Cancelled, Failed };
  struct Job {
    std::mutex mutex;
    std::condition_variable changed;
    State state = State::Pending;
    std::function<void()> work;
    std::exception_ptr error;
    std::chrono::steady_clock::time_point deadline;
    Job(std::function<void()> fn, std::chrono::milliseconds maxAge)
      : work(std::move(fn)), deadline(std::chrono::steady_clock::now()+maxAge) {}
  };
  using Ticket = std::shared_ptr<Job>;
  Ticket submit(std::function<void()> work, std::chrono::milliseconds maxAge=std::chrono::seconds(1));
  State wait(const Ticket &job, std::chrono::milliseconds timeout);
  bool cancel(const Ticket &job);
  void drain(unsigned limit = 8);
  void close();
  bool executing() const;
private:
  std::mutex mutex;
  std::deque<Ticket> pending;
  bool closed = false;
  static thread_local GameTasks *current;
};
GameTasks &GameThreadTasks();
}
