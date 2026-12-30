#pragma once
#include "../../core/include/poser/core/movement_lease.h"

namespace poser {
// EF has three controls. Only the first (movement) is mandatory.
template<class Backend> using ActorMovementLease = MovementLease<Backend,3,0>;
}
