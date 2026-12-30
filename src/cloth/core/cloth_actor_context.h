#pragma once
#include <array>
#include <atomic>
#include <cassert>
#include <memory>
#include <mutex>

// Slot zero is the editor/single player; slots 1..4 are squad members.
// Selection is thread local, while each actor's state survives deferred native
// restoration. Unity accesses still require the game's thread and pose lock.
constexpr unsigned ClothActorCount = 64; // Stable storage for native callbacks: 0 fallback, 1..4 squad, 5+ instances.
static thread_local unsigned s_clothActorIndex = 0;
struct ClothActorScope {
  unsigned previous = s_clothActorIndex;
  explicit ClothActorScope(unsigned slot) { assert(slot < ClothActorCount); s_clothActorIndex = slot; }
  ~ClothActorScope() { s_clothActorIndex = previous; }
  ClothActorScope(const ClothActorScope &) = delete;
  ClothActorScope &operator=(const ClothActorScope &) = delete;
};
template<class T> struct ClothActorBank {
  std::array<std::unique_ptr<T>, ClothActorCount> values{};
  std::array<std::atomic<T *>, ClothActorCount> ptrs{};
  std::mutex lock;
  T *TryAt(unsigned slot) const {
    assert(slot < ClothActorCount);
    return ptrs[slot].load(std::memory_order_acquire);
  }
  T &At(unsigned slot) {
    assert(slot < ClothActorCount);
    if (T *p = ptrs[slot].load(std::memory_order_acquire)) return *p;
    std::lock_guard<std::mutex> guard(lock);
    T *p = values[slot].get();
    if (!p) {
      values[slot] = std::make_unique<T>();
      p = values[slot].get();
      ptrs[slot].store(p, std::memory_order_release);
    }
    return *p;
  }
  T &Get() { return At(s_clothActorIndex); }
};
