#pragma once
#include <map>
#include <memory>
#include <string>
namespace poser {
// Exclusive process resource: releasing an unrelated actor is a no-op.
struct ActorBinding {
  std::string key;
  void bind(const std::string &actor) {key=actor;}
  bool owns(const std::string &actor) const {return !key.empty()&&key==actor;}
  bool release(const std::string &actor) {if(!owns(actor))return false;key.clear();return true;}
};
template<class State> struct ActorFeatureScope {
  State *&selected;
  State *previous;
  ActorFeatureScope(State *&view,State &target):selected(view),previous(view){selected=&target;}
  ~ActorFeatureScope(){selected=previous;}
  ActorFeatureScope(const ActorFeatureScope &)=delete;
  ActorFeatureScope &operator=(const ActorFeatureScope &)=delete;
};
// Keys come from ActorRegistry, never a model name or recycled native address.
// Selecting an editor view neither starts nor stops a feature.
template<class State> class ActorFeatureStore {
public:
  State &select(const std::string &key) {
    auto &state=states[key];
    if(!state)state=std::make_unique<State>();
    return *state;
  }
  auto &all() {return states;}
  void erase(const std::string &key) {states.erase(key);}
private:
  std::map<std::string,std::unique_ptr<State>> states;
};
}
