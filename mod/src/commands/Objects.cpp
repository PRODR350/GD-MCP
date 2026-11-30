#include "../util/Editor.hpp"

#include <algorithm>
#include <cmath>
#include <map>
#include <set>
#include <unordered_set>

using namespace geode::prelude;
using namespace gdmcp;
using namespace gdmcp::editor;

namespace {
    bool hasFilter(json const& params) {
        static char const* filters[] = {"uids", "ids", "groups", "colors", "types", "rect", "editorLayer", "triggers", "selected"};
        return std::any_of(std::begin(filters), std::end(filters), [&](char const* key) { return params.contains(key); });
    }

    json uidList(std::vector<GameObject*> const& objects) {
        json out = json::array();
        for (auto obj : objects) out.push_back(obj->m_uniqueID);
        return out;
    }

    void selectIfRequested(LevelEditorLayer* layer, std::vector<GameObject*> const& objects, json const& params) {
        if (!param<bool>(params, "select", false) || objects.empty()) return;
        layer->m_editorUI->deselectAll();
        layer->m_editorUI->selectObjects(toArray(objects), true);
    }

    // Applies one edit description to a parsed object string.
    void applyEdit(objstr::Props& props, json const& edit) {
        if (edit.contains("set")) {
            auto const& set = edit["set"];
            if (!set.is_object()) throw CommandError("'set' must be an object of {key: value}");
            for (auto const& [key, value] : set.items()) {
                if (key == "1") throw CommandError("changing the object id (key 1) is not allowed; delete and add instead");
                if (value.is_null()) objstr::remove(props, key);
                else objstr::set(props, key, objstr::toValue(value));
            }
        }
        if (edit.contains("remove")) {
            for (auto const& key : edit["remove"]) objstr::remove(props, key.get<std::string>());
        }
        if (edit.contains("addGroups") || edit.contains("removeGroups") || edit.contains("setGroups")) {
            std::vector<int> groups;
            if (edit.contains("setGroups")) {
                for (auto const& g : edit["setGroups"]) groups.push_back(g.get<int>());
            }
            else {
                groups = objstr::parseGroups(objstr::get(props, "57").value_or(""));
            }
            if (edit.contains("addGroups")) {
                for (auto const& g : edit["addGroups"]) {
                    int id = g.get<int>();
                    if (std::find(groups.begin(), groups.end(), id) == groups.end()) groups.push_back(id);
                }
            }
            if (edit.contains("removeGroups")) {
                for (auto const& g : edit["removeGroups"]) {
                    int id = g.get<int>();
                    std::erase(groups, id);
                }
            }
            for (int id : groups) {
                if (id < 1 || id > 9999) throw CommandError("group ids must be in [1, 9999]");
            }
            if (groups.size() > 10) throw CommandError("an object can have at most 10 groups");
            if (groups.empty()) objstr::remove(props, "57");
            else objstr::set(props, "57", objstr::joinGroups(groups));
        }
    }

    CCPoint pivotFor(json const& params, std::vector<GameObject*> const& objects, bool& each) {
        each = false;
        if (params.contains("pivot")) {
            auto const& p = params["pivot"];
            if (p.is_string()) {
                auto mode = p.get<std::string>();
                if (mode == "each") {
                    each = true;
                    return CCPointZero;
                }
                if (mode != "center") throw CommandError("pivot must be {x,y}, \"center\" or \"each\"");
            }
            else {
                return toInternal(CCPoint(p.value("x", 0.f), p.value("y", 0.f)));
            }
        }
        // Bounding-box center of the object positions.
        float minX = INFINITY, minY = INFINITY, maxX = -INFINITY, maxY = -INFINITY;
        for (auto obj : objects) {
            auto pos = obj->getRealPosition();
            minX = std::min(minX, pos.x); maxX = std::max(maxX, pos.x);
            minY = std::min(minY, pos.y); maxY = std::max(maxY, pos.y);
        }
        return CCPoint((minX + maxX) / 2.f, (minY + maxY) / 2.f);
    }
}

static CommandRegistrar s_add(
    "objects.add",
    "Create objects from a GD object string ('k,v,k,v;k,v,...'). Params: objectString, undo=true, select=false.",
    true,
    [](json const& params) -> json {
        auto layer = requireEditable();
        auto str = param<std::string>(params, "objectString", "");
        if (str.empty()) throw CommandError("'objectString' is required");
        auto created = createFromString(layer, str, param<bool>(params, "undo", true));
        selectIfRequested(layer, created, params);
        refreshUI(layer);
        notifyActivity(fmt::format("MCP: +{} objects", created.size()));
        return json{{"created", created.size()}, {"uids", uidList(created)}};
    }
);

static CommandRegistrar s_get(
    "objects.get",
    "Query objects. Filter params: uids, ids, groups, colors, types, rect{x1,y1,x2,y2|x,y,w,h}, editorLayer, triggers, selected. "
    "Options: props=false (include every raw key), limit=1000, offset=0.",
    false,
    [](json const& params) -> json {
        auto layer = require();
        auto objects = filterObjects(layer, params);
        bool withProps = param<bool>(params, "props", false);
        size_t limit = static_cast<size_t>(std::max(0, param<int>(params, "limit", 1000)));
        size_t offset = static_cast<size_t>(std::max(0, param<int>(params, "offset", 0)));
        json list = json::array();
        for (size_t i = offset; i < objects.size() && list.size() < limit; i++) {
            list.push_back(describe(objects[i], layer, withProps));
        }
        return json{{"total", objects.size()}, {"offset", offset}, {"returned", list.size()}, {"objects", std::move(list)}};
    }
);

static CommandRegistrar s_edit(
    "objects.edit",
    "Edit raw properties. Either {uids, set, remove, addGroups, removeGroups, setGroups} applied to all, "
    "or {edits:[{uid, set, remove, addGroups, removeGroups, setGroups}]}. Objects are recreated (new uids returned).",
    true,
    [](json const& params) -> json {
        auto layer = requireEditable();
        std::vector<std::pair<GameObject*, json>> work;
        if (params.contains("edits")) {
            auto map = uidMap(layer);
            for (auto const& edit : params["edits"]) {
                int uid = edit.value("uid", -1);
                auto it = map.find(uid);
                if (it == map.end()) throw CommandError("unknown object uid " + std::to_string(uid));
                work.emplace_back(it->second, edit);
            }
        }
        else {
            if (!hasFilter(params)) throw CommandError("objects.edit needs 'edits' or a filter (uids, ids, groups, rect, selected...)");
            auto objects = filterObjects(layer, params);
            for (auto obj : objects) work.emplace_back(obj, params);
        }
        if (work.empty()) return json{{"edited", 0}, {"uids", json::array()}, {"map", json::array()}};

        std::string joined;
        std::vector<GameObject*> old;
        json oldUids = json::array();
        for (auto& [obj, edit] : work) {
            auto props = objstr::parse(saveString(obj, layer));
            applyEdit(props, edit);
            if (!joined.empty()) joined += ';';
            joined += objstr::serialize(props);
            old.push_back(obj);
            oldUids.push_back(obj->m_uniqueID);
        }
        bool undo = param<bool>(params, "undo", true);
        deleteObjects(layer, old, undo);
        auto created = createFromString(layer, joined, undo);
        selectIfRequested(layer, created, params);
        refreshUI(layer);

        json map = json::array();
        for (size_t i = 0; i < created.size() && i < oldUids.size(); i++) {
            map.push_back({oldUids[i], created[i]->m_uniqueID});
        }
        notifyActivity(fmt::format("MCP: edited {} objects", created.size()));
        return json{{"edited", created.size()}, {"uids", uidList(created)}, {"map", std::move(map)}};
    }
);

static CommandRegistrar s_delete(
    "objects.delete",
    "Delete objects matching a filter (same filter as objects.get; an empty filter is refused, use all=true). undo=true.",
    true,
    [](json const& params) -> json {
        auto layer = requireEditable();
        std::vector<GameObject*> objects;
        if (param<bool>(params, "all", false)) {
            objects = allObjects(layer);
        }
        else {
            if (!hasFilter(params)) throw CommandError("refusing to delete without a filter (pass all=true to clear the level)");
            objects = filterObjects(layer, params);
        }
        deleteObjects(layer, objects, param<bool>(params, "undo", true));
        refreshUI(layer);
        notifyActivity(fmt::format("MCP: -{} objects", objects.size()));
        return json{{"deleted", objects.size()}};
    }
);

static CommandRegistrar s_move(
    "objects.move",
    "Move objects in place (uids kept). Either {filter..., dx, dy} or {moves:[{uid, x, y} | {uid, dx, dy}]}.",
    true,
    [](json const& params) -> json {
        auto layer = requireEditable();
        auto ui = layer->m_editorUI;
        size_t moved = 0;
        if (params.contains("moves")) {
            auto map = uidMap(layer);
            for (auto const& m : params["moves"]) {
                auto it = map.find(m.value("uid", -1));
                if (it == map.end()) throw CommandError("unknown object uid " + std::to_string(m.value("uid", -1)));
                auto obj = it->second;
                CCPoint offset;
                if (m.contains("x") || m.contains("y")) {
                    auto pos = toLevel(obj->getRealPosition());
                    offset = CCPoint(m.value("x", pos.x) - pos.x, m.value("y", pos.y) - pos.y);
                }
                else {
                    offset = CCPoint(m.value("dx", 0.f), m.value("dy", 0.f));
                }
                ui->moveObject(obj, offset);
                moved++;
            }
        }
        else {
            auto objects = filterObjects(layer, params);
            CCPoint offset(param<float>(params, "dx", 0.f), param<float>(params, "dy", 0.f));
            for (auto obj : objects) ui->moveObject(obj, offset);
            moved = objects.size();
        }
        refreshUI(layer);
        return json{{"moved", moved}};
    }
);

static CommandRegistrar s_rotate(
    "objects.rotate",
    "Rotate objects in place by `angle` degrees (clockwise) around pivot {x,y} | \"center\" (default) | \"each\". lockRotation=false keeps positions only.",
    true,
    [](json const& params) -> json {
        auto layer = requireEditable();
        auto objects = filterObjects(layer, params);
        float angle = param<float>(params, "angle", 0.f);
        bool lock = param<bool>(params, "lockRotation", false);
        bool each = false;
        auto pivot = pivotFor(params, objects, each);
        if (each) {
            for (auto obj : objects) {
                auto arr = toArray({obj});
                layer->m_editorUI->rotateObjects(arr, angle, obj->getRealPosition(), lock);
            }
        }
        else if (!objects.empty()) {
            layer->m_editorUI->rotateObjects(toArray(objects), angle, pivot, lock);
        }
        refreshUI(layer);
        return json{{"rotated", objects.size()}, {"pivot", each ? json("each") : pointJson(toLevel(pivot))}};
    }
);

static CommandRegistrar s_scale(
    "objects.scale",
    "Scale objects in place by factor (or factorX/factorY) around pivot {x,y} | \"center\" | \"each\". moveObjects=true also scales positions.",
    true,
    [](json const& params) -> json {
        auto layer = requireEditable();
        auto objects = filterObjects(layer, params);
        float factor = param<float>(params, "factor", 1.f);
        float fx = param<float>(params, "factorX", factor);
        float fy = param<float>(params, "factorY", factor);
        bool movePositions = param<bool>(params, "moveObjects", true);
        bool each = false;
        auto pivot = pivotFor(params, objects, each);
        for (auto obj : objects) {
            obj->updateCustomScaleX(obj->m_scaleX * fx);
            obj->updateCustomScaleY(obj->m_scaleY * fy);
            if (movePositions && !each) {
                auto pos = obj->getRealPosition();
                CCPoint target(pivot.x + (pos.x - pivot.x) * fx, pivot.y + (pos.y - pivot.y) * fy);
                layer->m_editorUI->moveObject(obj, target - pos);
            }
        }
        refreshUI(layer);
        return json{{"scaled", objects.size()}};
    }
);

static CommandRegistrar s_select(
    "objects.select",
    "Select objects in the editor (same filter as objects.get). add=false replaces the selection. Empty filter + clear=true deselects.",
    true,
    [](json const& params) -> json {
        auto layer = require();
        auto ui = layer->m_editorUI;
        if (param<bool>(params, "clear", false)) {
            ui->deselectAll();
            return json{{"selected", 0}};
        }
        auto objects = filterObjects(layer, params);
        if (!param<bool>(params, "add", false)) ui->deselectAll();
        if (!objects.empty()) ui->selectObjects(toArray(objects), true);
        refreshUI(layer);
        return json{{"selected", objects.size()}, {"uids", uidList(objects)}};
    }
);

static CommandRegistrar s_selection(
    "selection.get",
    "Return the objects currently selected by the user in the editor. props=false.",
    false,
    [](json const& params) -> json {
        auto layer = require();
        json filter = {{"selected", true}};
        auto objects = filterObjects(layer, filter);
        bool withProps = param<bool>(params, "props", false);
        json list = json::array();
        for (auto obj : objects) list.push_back(describe(obj, layer, withProps));
        return json{{"count", objects.size()}, {"objects", std::move(list)}};
    }
);

static CommandRegistrar s_stats(
    "objects.stats",
    "Counts per object id, used groups and bounds of the level (or of a filter).",
    false,
    [](json const& params) -> json {
        auto layer = require();
        auto objects = filterObjects(layer, params);
        std::map<int, int> perId;
        std::set<int> groups;
        float minX = INFINITY, minY = INFINITY, maxX = -INFINITY, maxY = -INFINITY;
        int triggers = 0;
        for (auto obj : objects) {
            perId[obj->m_objectID]++;
            if (obj->isTrigger()) triggers++;
            if (obj->m_groups) {
                for (int i = 0; i < obj->m_groupCount && i < 10; i++) {
                    if ((*obj->m_groups)[i] > 0) groups.insert((*obj->m_groups)[i]);
                }
            }
            auto pos = toLevel(obj->getRealPosition());
            minX = std::min(minX, pos.x); maxX = std::max(maxX, pos.x);
            minY = std::min(minY, pos.y); maxY = std::max(maxY, pos.y);
        }
        json ids = json::object();
        for (auto [id, count] : perId) ids[std::to_string(id)] = count;
        json bounds = objects.empty() ? json(nullptr) : json{{"x1", minX}, {"y1", minY}, {"x2", maxX}, {"y2", maxY}};
        return json{
            {"count", objects.size()},
            {"triggers", triggers},
            {"perId", std::move(ids)},
            {"groupsUsed", std::vector<int>(groups.begin(), groups.end())},
            {"bounds", std::move(bounds)},
        };
    }
);
