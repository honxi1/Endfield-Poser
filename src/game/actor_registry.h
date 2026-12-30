#pragma once
#include <cstdint>
#include <functional>
#include <map>
#include <string>

namespace poser {
// Retain managed wrappers until their native actor dies, so an address cannot
// silently identify a different actor. Generation keys survive address reuse.
class ActorRegistry {
public:
  using Handle=uint32_t;
  struct Api {
    Handle (*retain)(void *);
    void *(*target)(Handle);
    bool (*alive)(void *);
    void (*release)(Handle);
  };
  explicit ActorRegistry(Api api) : api(api) {}
  std::string key(void *actor,const std::string &model) {
    if(!actor||!api.alive(actor))return {};
    auto it=entries.find(actor);
    if(it!=entries.end())return it->second.key;
    Handle handle=api.retain(actor);
    if(!handle)return {};
    std::string key=model+"#"+std::to_string(++generation);
    entries.emplace(actor,Entry{handle,key});
    return key;
  }
  void prune(const std::function<void(const std::string &)> &expired) {
    for(auto it=entries.begin();it!=entries.end();) {
      void *actor=api.target(it->second.handle);
      if(actor&&api.alive(actor)) {++it;continue;}
      expired(it->second.key);
      api.release(it->second.handle);
      it=entries.erase(it);
    }
  }
  void clear(const std::function<void(const std::string &)> &expired) {
    for(const auto &entry:entries) {
      expired(entry.second.key);api.release(entry.second.handle);
    }
    entries.clear();
  }
  bool contains(const std::string &key) const {
    for(const auto &entry:entries)if(entry.second.key==key)return true;
    return false;
  }
private:
  struct Entry {Handle handle;std::string key;};
  Api api;
  uint64_t generation=0;
  std::map<void *,Entry> entries;
};
}
