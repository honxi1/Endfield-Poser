#pragma once
#include "../../core/include/poser/core/grab_projection.h"

namespace interaction::grab {
using poser::projection::Viewport;
using poser::projection::Camera;
using poser::projection::Drag;
using poser::projection::project;
using poser::projection::begin;
using poser::projection::move;
namespace detail = poser::projection::detail;
} // namespace interaction::grab
