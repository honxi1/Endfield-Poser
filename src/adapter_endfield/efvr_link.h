#pragma once
#include <cstdint>

// Synchronous x64 ABI, on the admitted render callback. All positions
// are Unity world coordinates. Only Poser knows the selected actor.
namespace efvr_link {
constexpr uint32_t Version = 2;
enum FrameFlags : uint32_t { HeadValid = 1 };
enum GripState : uint32_t { Valid = 1, Down = 2, Pressed = 4, Cancelled = 8 };
struct Hand { float world[3]{}; uint32_t state = 0; };
struct Frame {
    uint32_t bytes = sizeof(Frame), version = Version;
    int32_t unityFrame = -1;
    uint32_t flags = 0;
    uint64_t grant = 0; // Zero allows viewing only.
    float centerWorld[3]{};
    Hand hands[2]{};
};
static_assert(sizeof(Frame) == 72 && sizeof(Hand) == 16);
using BeginFn = bool (*)(Frame*);
using EndFn = void (*)();
}
