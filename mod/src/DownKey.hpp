#pragma once

#include <Geode/Geode.hpp>

namespace gdmcp {
    // GD has no Down input: Down arrow / S spawn the group set in the "down-group" setting, so levels get a 4th direction.
    void pressDown(GJBaseGameLayer* layer);
}
