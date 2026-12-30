#pragma once
#include <array>
#include <cstddef>

namespace poser {
// Backend owns retained objects and verifies the original entity generation.
// Capture every original before the first write; rollback includes failed writes.
template<class Backend, std::size_t Count, std::size_t Required>
class MovementLease {
  static_assert(Required < Count,"required control must be in range");
  std::array<bool,Count> captured_{},original_{};
  bool active_=false;
public:
  Backend backend{};
  MovementLease()=default;
  MovementLease(const MovementLease &)=delete;
  MovementLease &operator=(const MovementLease &)=delete;
  ~MovementLease(){release();}
  bool active()const{return active_;}
  bool acquire() {
    if(active_)return maintain();
    captured_.fill(false);
    if(!backend.valid())return false;
    for(std::size_t i=0;i<Count;++i)if(backend.present(i)) {
      if(!backend.read(i,original_[i]))return false;
      captured_[i]=true;
    }
    if(!captured_[Required])return false;
    active_=true;
    if(maintain())return true;
    release();return false;
  }
  bool maintain() {
    if(!active_)return true;
    if(!backend.valid())return false;
    for(std::size_t i=0;i<Count;++i)if(captured_[i]) {
      bool current=false;
      if(!backend.read(i,current))return false;
      const bool wanted=backend.desired(i);
      if(current!=wanted&&!backend.write(i,wanted))return false;
    }
    return true;
  }
  bool release() {
    if(!active_)return true;
    active_=false;
    if(!backend.valid())return true; // Never restore onto a recycled entity.
    bool ok=true;
    for(std::size_t n=Count;n>0;--n) {
      const std::size_t i=n-1;
      if(captured_[i])ok=backend.write(i,original_[i])&&ok;
    }
    return ok;
  }
};
}
