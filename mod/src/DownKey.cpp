#include "DownKey.hpp"

#include <Geode/modify/CCKeyboardDispatcher.hpp>

using namespace geode::prelude;

namespace gdmcp {
    void pressDown(GJBaseGameLayer* layer) {
        int group = static_cast<int>(Mod::get()->getSettingValue<int64_t>("down-group"));
        if (!layer || group <= 0) return;
        layer->spawnGroup(group, false, 0.0, {}, 0, 0);
    }
}

namespace {
    GJBaseGameLayer* runningLayer() {
        if (auto play = PlayLayer::get()) return play->m_isPaused ? nullptr : play;
        auto editor = LevelEditorLayer::get();
        if (editor && editor->m_playbackMode == PlaybackMode::Playing) return editor;
        return nullptr;
    }
}

class $modify(DownKeyDispatcher, CCKeyboardDispatcher) {
    bool dispatchKeyboardMSG(enumKeyCodes key, bool isKeyDown, bool isKeyRepeat, double timestamp) {
        if (isKeyDown && !isKeyRepeat && (key == KEY_Down || key == KEY_ArrowDown || key == KEY_S)) {
            if (auto layer = runningLayer()) gdmcp::pressDown(layer);
        }
        return CCKeyboardDispatcher::dispatchKeyboardMSG(key, isKeyDown, isKeyRepeat, timestamp);
    }
};
