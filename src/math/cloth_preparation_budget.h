#pragma once
#include <cstdint>
namespace cloth_schedule {
// One actor's expensive preparation per frame, with round-robin waiters.
// Native completion, active simulation and restoration never use this gate.
struct PreparationBudget {
  int frame=-1, owner=-1;
  uint64_t waiting=0;
  unsigned next=0;
  double startMs=-1;
  void cancel(unsigned actor) {if(actor<64)waiting&=~(uint64_t(1)<<actor);}
  bool acquire(unsigned actor,int currentFrame,double nowMs) {
    if(actor>=64||currentFrame<0)return false;
    waiting|=uint64_t(1)<<actor;
    if(frame!=currentFrame) {
      frame=currentFrame;owner=-1;startMs=-1;
      for(unsigned k=0;k<64;++k) {const unsigned n=(next+k)%64;
        if(waiting&(uint64_t(1)<<n)) {owner=int(n);next=(n+1)%64;break;}}
    }
    if(owner!=int(actor))return false;
    if(startMs<0)startMs=nowMs;
    if(nowMs-startMs>=4)return false;
    waiting&=~(uint64_t(1)<<actor);return true;
  }
};
}
