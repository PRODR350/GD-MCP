#include "Editor.hpp"

#include <algorithm>
#include <unordered_set>

using namespace geode::prelude;

namespace gdmcp::editor {
    LevelEditorLayer* require() {
        auto layer = LevelEditorLayer::get();
        if (!layer || !layer->m_editorUI) {
            throw CommandError(
                "The level editor is not open. Open a level in the editor first "
                "(or call editor.open from the menus)."
            );
        }
        return layer;
    }

    LevelEditorLayer* requireEditable() {
        auto layer = require();
        if (layer->m_playbackMode != PlaybackMode::Not) {
            layer->m_editorUI->onStopPlaytest(nullptr);
        }
        return layer;
    }

    std::vector<GameObject*> allObjects(LevelEditorLayer* layer) {
        std::vector<GameObject*> out;
        auto objects = layer->m_objects;
        if (!objects) return out;
        out.reserve(objects->count());
        for (unsigned i = 0; i < objects->count(); i++) {
            if (auto obj = typeinfo_cast<GameObject*>(objects->objectAtIndex(i))) {
                out.push_back(obj);
            }
        }
        return out;
    }

    std::unordered_map<int, GameObject*> uidMap(LevelEditorLayer* layer) {
        std::unordered_map<int, GameObject*> map;
        for (auto obj : allObjects(layer)) map[obj->m_uniqueID] = obj;
        return map;
    }

    std::vector<GameObject*> resolveUids(LevelEditorLayer* layer, json const& uids) {
        if (!uids.is_array()) throw CommandError("'uids' must be an array of object uids");
        auto map = uidMap(layer);
        std::vector<GameObject*> out;
        std::vector<int> missing;
        std::unordered_set<int> seen;
        for (auto const& v : uids) {
            int uid = v.get<int>();
            if (!seen.insert(uid).second) continue;
            auto it = map.find(uid);
            if (it == map.end()) missing.push_back(uid);
            else out.push_back(it->second);
        }
        if (!missing.empty()) {
            std::string list;
            for (size_t i = 0; i < missing.size() && i < 20; i++) list += (i ? "," : "") + std::to_string(missing[i]);
            throw CommandError("unknown object uid(s): " + list + " (uids change when objects are recreated; re-query with objects.get)");
        }
        return out;
    }

    namespace {
        bool hasAnyGroup(GameObject* obj, std::unordered_set<int> const& groups) {
            if (!obj->m_groups) return false;
            for (int i = 0; i < obj->m_groupCount && i < 10; i++) {
                if (groups.contains((*obj->m_groups)[i])) return true;
            }
            return false;
        }

        std::unordered_set<int> intSet(json const& arr, char const* name) {
            if (!arr.is_array()) throw CommandError(std::string("'") + name + "' must be an array of integers");
            std::unordered_set<int> out;
            for (auto const& v : arr) out.insert(v.get<int>());
            return out;
        }
    }

    std::vector<GameObject*> filterObjects(LevelEditorLayer* layer, json const& filter) {
        std::vector<GameObject*> source;
        if (filter.contains("uids")) {
            source = resolveUids(layer, filter["uids"]);
        }
        else if (param<bool>(filter, "selected", false)) {
            if (auto sel = layer->m_editorUI->getSelectedObjects()) {
                for (unsigned i = 0; i < sel->count(); i++) {
                    if (auto obj = typeinfo_cast<GameObject*>(sel->objectAtIndex(i))) source.push_back(obj);
                }
            }
        }
        else {
            source = allObjects(layer);
        }

        std::unordered_set<int> ids, groups, colors, types;
        bool byIds = filter.contains("ids"), byGroups = filter.contains("groups");
        bool byColors = filter.contains("colors"), byTypes = filter.contains("types");
        if (byIds) ids = intSet(filter["ids"], "ids");
        if (byGroups) groups = intSet(filter["groups"], "groups");
        if (byColors) colors = intSet(filter["colors"], "colors");
        if (byTypes) types = intSet(filter["types"], "types");

        bool byRect = filter.contains("rect");
        float x1 = 0, y1 = 0, x2 = 0, y2 = 0;
        if (byRect) {
            auto const& r = filter["rect"];
            if (r.contains("w")) {
                x1 = r.value("x", 0.f); y1 = r.value("y", 0.f);
                x2 = x1 + r.value("w", 0.f); y2 = y1 + r.value("h", 0.f);
            }
            else {
                x1 = r.value("x1", 0.f); y1 = r.value("y1", 0.f);
                x2 = r.value("x2", 0.f); y2 = r.value("y2", 0.f);
            }
            if (x1 > x2) std::swap(x1, x2);
            if (y1 > y2) std::swap(y1, y2);
        }

        bool byLayer = filter.contains("editorLayer");
        int editorLayer = byLayer ? filter["editorLayer"].get<int>() : 0;
        int triggers = filter.contains("triggers") ? (filter["triggers"].get<bool>() ? 1 : 0) : -1;

        std::vector<GameObject*> out;
        out.reserve(source.size());
        for (auto obj : source) {
            if (byIds && !ids.contains(obj->m_objectID)) continue;
            if (byGroups && !hasAnyGroup(obj, groups)) continue;
            if (byTypes && !types.contains(static_cast<int>(obj->m_objectType))) continue;
            if (byColors) {
                bool match = (obj->m_baseColor && colors.contains(obj->m_baseColor->m_colorID)) ||
                    (obj->m_detailColor && colors.contains(obj->m_detailColor->m_colorID));
                if (!match) continue;
            }
            if (byLayer && obj->m_editorLayer != editorLayer && obj->m_editorLayer2 != editorLayer) continue;
            if (triggers != -1 && obj->isTrigger() != (triggers == 1)) continue;
            if (byRect) {
                auto p = toLevel(obj->getRealPosition());
                if (p.x < x1 || p.x > x2 || p.y < y1 || p.y > y2) continue;
            }
            out.push_back(obj);
        }
        return out;
    }

    std::string saveString(GameObject* obj, LevelEditorLayer* layer) {
        return obj->getSaveString(layer);
    }

    json describe(GameObject* obj, LevelEditorLayer* layer, bool withProps) {
        auto raw = saveString(obj, layer);
        auto props = objstr::parse(raw);
        auto pos = toLevel(obj->getRealPosition());
        double uniform = objstr::getNumber(props, "32", 1.0);
        auto groups = objstr::parseGroups(objstr::get(props, "57").value_or(""));

        json j = {
            {"uid", obj->m_uniqueID},
            {"id", obj->m_objectID},
            {"x", objstr::getNumber(props, "2", pos.x)},
            {"y", objstr::getNumber(props, "3", pos.y)},
            {"rotation", objstr::getNumber(props, "6", 0.0)},
            {"scaleX", objstr::getNumber(props, "128", uniform)},
            {"scaleY", objstr::getNumber(props, "129", uniform)},
            {"flipX", objstr::getNumber(props, "4", 0) != 0},
            {"flipY", objstr::getNumber(props, "5", 0) != 0},
            {"groups", groups},
            {"zLayer", static_cast<int>(obj->m_zLayer)},
            {"zOrder", obj->m_zOrder},
            {"editorLayer", obj->m_editorLayer},
            {"editorLayer2", obj->m_editorLayer2},
            {"color1", obj->m_baseColor ? obj->m_baseColor->m_colorID : 0},
            {"color2", obj->m_detailColor ? obj->m_detailColor->m_colorID : 0},
            {"type", static_cast<int>(obj->m_objectType)},
            {"trigger", obj->isTrigger()},
        };
        if (withProps) {
            json p = json::object();
            for (auto const& [k, v] : props) p[k] = v;
            j["props"] = std::move(p);
            j["raw"] = std::move(raw);
        }
        return j;
    }

    CCArray* toArray(std::vector<GameObject*> const& objects) {
        auto arr = CCArray::createWithCapacity(std::max<size_t>(1, objects.size()));
        for (auto obj : objects) arr->addObject(obj);
        return arr;
    }

    std::vector<GameObject*> createFromString(LevelEditorLayer* layer, std::string const& objects, bool undo) {
        std::vector<GameObject*> out;
        if (objects.empty()) return out;
        auto created = layer->createObjectsFromString(objects, true, true);
        if (!created) return out;
        auto copy = CCArray::createWithCapacity(std::max(1u, created->count()));
        for (unsigned i = 0; i < created->count(); i++) {
            if (auto obj = typeinfo_cast<GameObject*>(created->objectAtIndex(i))) {
                copy->addObject(obj);
                out.push_back(obj);
            }
        }
        if (undo && copy->count()) {
            layer->addToUndoList(UndoObject::createWithArray(copy, UndoCommand::Paste), false);
        }
        return out;
    }

    void deleteObjects(LevelEditorLayer* layer, std::vector<GameObject*> const& objects, bool undo) {
        if (objects.empty()) return;
        auto ui = layer->m_editorUI;
        if (ui) ui->deselectAll();
        // The array keeps every object alive until the undo entry (or the autorelease pool) drops it.
        auto arr = toArray(objects);
        if (undo) {
            layer->addToUndoList(UndoObject::createWithArray(arr, UndoCommand::DeleteMulti), false);
        }
        for (auto obj : objects) {
            if (ui) ui->deleteObject(obj, true);
            else layer->removeObject(obj, true);
        }
    }

    void refreshUI(LevelEditorLayer* layer) {
        if (auto ui = layer->m_editorUI) {
            ui->updateButtons();
            ui->updateObjectInfoLabel();
        }
    }

    json pointJson(CCPoint const& p) {
        return json{{"x", p.x}, {"y", p.y}};
    }
}
