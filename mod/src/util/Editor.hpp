#pragma once

#include <Geode/Geode.hpp>

#include <nlohmann/json.hpp>

#include <string>
#include <unordered_map>
#include <vector>

#include "../Bridge.hpp"
#include "ObjectString.hpp"

namespace gdmcp::editor {
    using json = nlohmann::json;

    // Throws CommandError when the editor is not open.
    LevelEditorLayer* require();
    // Same, and stops an active playtest so the level can be modified safely.
    LevelEditorLayer* requireEditable();

    std::vector<GameObject*> allObjects(LevelEditorLayer* layer);
    std::unordered_map<int, GameObject*> uidMap(LevelEditorLayer* layer);
    std::vector<GameObject*> resolveUids(LevelEditorLayer* layer, json const& uids);

    // Selection of objects through a JSON filter (see objects.get in the README).
    std::vector<GameObject*> filterObjects(LevelEditorLayer* layer, json const& filter);

    std::string saveString(GameObject* obj, LevelEditorLayer* layer);
    json describe(GameObject* obj, LevelEditorLayer* layer, bool withProps);

    cocos2d::CCArray* toArray(std::vector<GameObject*> const& objects);

    // Undo-aware primitives.
    std::vector<GameObject*> createFromString(LevelEditorLayer* layer, std::string const& objects, bool undo);
    void deleteObjects(LevelEditorLayer* layer, std::vector<GameObject*> const& objects, bool undo);

    void refreshUI(LevelEditorLayer* layer);

    // JSON helpers.
    template <class T>
    T param(json const& params, char const* key, T fallback) {
        if (!params.is_object() || !params.contains(key) || params[key].is_null()) return fallback;
        try {
            return params[key].get<T>();
        }
        catch (std::exception const&) {
            throw CommandError(std::string("invalid type for parameter '") + key + "'");
        }
    }

    json pointJson(cocos2d::CCPoint const& p);

    // The editor keeps positions 90 units higher than level strings (internal ground top = 90).
    // The bridge only exposes level-string coordinates, where the ground top is y = 0.
    inline constexpr float kGroundOffset = 90.f;
    inline cocos2d::CCPoint toLevel(cocos2d::CCPoint const& p) { return {p.x, p.y - kGroundOffset}; }
    inline cocos2d::CCPoint toInternal(cocos2d::CCPoint const& p) { return {p.x, p.y + kGroundOffset}; }
}
