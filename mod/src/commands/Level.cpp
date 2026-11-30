#include "../util/Editor.hpp"

#include <algorithm>
#include <cctype>
#include <set>
#include <unordered_set>

using namespace geode::prelude;
using namespace gdmcp;
using namespace gdmcp::editor;

namespace {
    char const* sceneName() {
        if (LevelEditorLayer::get()) return "editor";
        if (PlayLayer::get()) return "playing";
        return "menu";
    }

    json cameraJson(LevelEditorLayer* layer) {
        auto objLayer = layer->m_objectLayer;
        auto win = CCDirector::sharedDirector()->getWinSize();
        float scale = objLayer->getScale();
        auto pos = objLayer->getPosition();
        auto bottomLeft = toLevel(CCPoint((0 - pos.x) / scale, (0 - pos.y) / scale));
        auto topRight = toLevel(CCPoint((win.width - pos.x) / scale, (win.height - pos.y) / scale));
        return json{
            {"x", (bottomLeft.x + topRight.x) / 2.f},
            {"y", (bottomLeft.y + topRight.y) / 2.f},
            {"zoom", scale},
            {"view", {{"x1", bottomLeft.x}, {"y1", bottomLeft.y}, {"x2", topRight.x}, {"y2", topRight.y}}},
            {"screen", {{"width", win.width}, {"height", win.height}}},
        };
    }

    json settingsJson(LevelEditorLayer* layer) {
        auto s = layer->m_levelSettings;
        auto level = layer->m_level;
        return json{
            {"gamemode", s->m_startMode},
            {"speed", static_cast<int>(s->m_startSpeed)},
            {"mini", s->m_startMini},
            {"dual", s->m_startDual},
            {"twoPlayer", s->m_twoPlayerMode},
            {"platformer", s->m_platformerMode},
            {"mirror", s->m_mirrorMode},
            {"rotateGameplay", s->m_rotateGameplay},
            {"reverseGameplay", s->m_reverseGameplay},
            {"flipGravity", s->m_isFlipped},
            {"songOffset", s->m_songOffset},
            {"fadeIn", s->m_fadeIn},
            {"fadeOut", s->m_fadeOut},
            {"background", s->m_backgroundIndex},
            {"ground", s->m_groundIndex},
            {"middleground", s->m_middleGroundIndex},
            {"groundLine", s->m_groundLineIndex},
            {"font", s->m_fontIndex},
            {"songId", level ? level->m_songID : 0},
            {"audioTrack", level ? level->m_audioTrack : 0},
            {"name", level ? std::string(level->m_levelName) : ""},
            {"description", level ? std::string(level->m_levelDesc) : ""},
        };
    }

    ccColor3B colorFrom(json const& p, ccColor3B fallback) {
        if (p.contains("hex")) {
            auto hex = p["hex"].get<std::string>();
            if (!hex.empty() && hex[0] == '#') hex = hex.substr(1);
            if (hex.size() != 6) throw CommandError("hex colors must look like #RRGGBB");
            unsigned v = 0;
            try {
                v = static_cast<unsigned>(std::stoul(hex, nullptr, 16));
            }
            catch (...) {
                throw CommandError("invalid hex color");
            }
            return ccColor3B{
                static_cast<GLubyte>((v >> 16) & 0xff),
                static_cast<GLubyte>((v >> 8) & 0xff),
                static_cast<GLubyte>(v & 0xff),
            };
        }
        auto clamp = [](int v) { return static_cast<GLubyte>(std::clamp(v, 0, 255)); };
        return ccColor3B{
            clamp(p.value("r", static_cast<int>(fallback.r))),
            clamp(p.value("g", static_cast<int>(fallback.g))),
            clamp(p.value("b", static_cast<int>(fallback.b))),
        };
    }

    void applyColor(ColorAction* action, json const& p) {
        auto color = colorFrom(p, action->m_fromColor);
        action->m_fromColor = color;
        action->m_toColor = color;
        action->m_color = color;
        if (p.contains("opacity")) {
            float opacity = std::clamp(p["opacity"].get<float>(), 0.f, 1.f);
            action->m_fromOpacity = opacity;
            action->m_toOpacity = opacity;
            action->m_currentOpacity = opacity;
        }
        if (p.contains("blending")) action->m_blending = p["blending"].get<bool>();
        if (p.contains("playerColor")) action->m_playerColor = std::clamp(p["playerColor"].get<int>(), 0, 2);
        if (p.contains("copyId")) action->m_copyID = std::max(0, p["copyId"].get<int>());
        if (p.contains("copyOpacity")) action->m_copyOpacity = p["copyOpacity"].get<bool>();
        if (p.contains("hsv")) {
            auto const& h = p["hsv"];
            action->m_copyHSV.h = h.value("h", 0.f);
            action->m_copyHSV.s = h.value("s", 1.f);
            action->m_copyHSV.v = h.value("v", 1.f);
            action->m_copyHSV.absoluteSaturation = h.value("sAbsolute", false);
            action->m_copyHSV.absoluteBrightness = h.value("vAbsolute", false);
        }
    }

    json colorJson(int id, ColorAction* a) {
        return json{
            {"id", id},
            {"r", a->m_fromColor.r},
            {"g", a->m_fromColor.g},
            {"b", a->m_fromColor.b},
            {"opacity", a->m_fromOpacity},
            {"blending", a->m_blending},
            {"playerColor", a->m_playerColor},
            {"copyId", a->m_copyID},
            {"copyOpacity", a->m_copyOpacity},
            {"hsv", {
                {"h", a->m_copyHSV.h}, {"s", a->m_copyHSV.s}, {"v", a->m_copyHSV.v},
                {"sAbsolute", a->m_copyHSV.absoluteSaturation}, {"vAbsolute", a->m_copyHSV.absoluteBrightness},
            }},
        };
    }

    std::string lower(std::string s) {
        std::transform(s.begin(), s.end(), s.begin(), [](unsigned char c) { return static_cast<char>(std::tolower(c)); });
        return s;
    }

    // Color channel ids referenced by the level header ("...|6_<id>_...|" inside kS38).
    std::set<int> headerColorIds(std::string const& header) {
        std::set<int> ids;
        auto start = header.find("kS38,");
        if (start == std::string::npos) return ids;
        start += 5;
        auto end = header.find(',', start);
        auto colors = header.substr(start, end == std::string::npos ? std::string::npos : end - start);
        size_t pos = 0;
        while (pos < colors.size()) {
            auto next = colors.find('|', pos);
            if (next == std::string::npos) next = colors.size();
            auto entry = colors.substr(pos, next - pos);
            // entry = k_v_k_v...
            size_t i = 0;
            std::vector<std::string> parts;
            while (i <= entry.size()) {
                auto j = entry.find('_', i);
                if (j == std::string::npos) j = entry.size();
                parts.push_back(entry.substr(i, j - i));
                i = j + 1;
            }
            for (size_t k = 0; k + 1 < parts.size(); k += 2) {
                if (parts[k] == "6") {
                    try { ids.insert(std::stoi(parts[k + 1])); } catch (...) {}
                }
            }
            pos = next + 1;
        }
        return ids;
    }
}

static CommandRegistrar s_ping(
    "ping",
    "Bridge, game and Geode versions plus the list of available methods.",
    false,
    [](json const&) -> json {
        json methods = json::array();
        for (auto cmd : listCommands()) {
            methods.push_back({{"name", cmd->name}, {"description", cmd->description}, {"mutates", cmd->mutates}, {"async", (bool)cmd->async}});
        }
        return json{
            {"mod", Mod::get()->getID()},
            {"modVersion", Mod::get()->getVersion().toVString()},
            {"geode", Loader::get()->getVersion().toVString()},
            {"gd", Loader::get()->getGameVersion()},
            {"platform", GEODE_PLATFORM_NAME},
            {"scene", sceneName()},
            {"methods", std::move(methods)},
        };
    }
);

static CommandRegistrar s_status(
    "status",
    "Current scene (menu/editor/playing) and, in the editor, level name, object count, selection, camera and playtest state.",
    false,
    [](json const&) -> json {
        json out = {{"scene", sceneName()}};
        if (auto layer = LevelEditorLayer::get(); layer && layer->m_editorUI) {
            auto sel = layer->m_editorUI->getSelectedObjects();
            out["level"] = {
                {"name", layer->m_level ? std::string(layer->m_level->m_levelName) : ""},
                {"objects", layer->m_objects ? layer->m_objects->count() : 0},
                {"selected", sel ? sel->count() : 0},
                {"playtest", static_cast<int>(layer->m_playbackMode)},
                {"currentEditorLayer", layer->m_currentLayer},
                {"gridSize", layer->m_editorUI->m_gridSize},
            };
            out["camera"] = cameraJson(layer);
        }
        else if (auto play = PlayLayer::get()) {
            out["level"] = {{"name", play->m_level ? std::string(play->m_level->m_levelName) : ""}};
        }
        return out;
    }
);

static CommandRegistrar s_info(
    "level.info",
    "Level settings, object count and bounds of the level open in the editor.",
    false,
    [](json const&) -> json {
        auto layer = require();
        auto objects = allObjects(layer);
        float minX = INFINITY, minY = INFINITY, maxX = -INFINITY, maxY = -INFINITY;
        for (auto obj : objects) {
            auto pos = toLevel(obj->getRealPosition());
            minX = std::min(minX, pos.x); maxX = std::max(maxX, pos.x);
            minY = std::min(minY, pos.y); maxY = std::max(maxY, pos.y);
        }
        return json{
            {"settings", settingsJson(layer)},
            {"objects", objects.size()},
            {"bounds", objects.empty() ? json(nullptr) : json{{"x1", minX}, {"y1", minY}, {"x2", maxX}, {"y2", maxY}}},
            {"camera", cameraJson(layer)},
        };
    }
);

static CommandRegistrar s_settingsGet(
    "level.settings.get",
    "Start settings: gamemode, speed, mini, dual, twoPlayer, platformer, mirror, flipGravity, song, background/ground/middleground/groundLine/font...",
    false,
    [](json const&) -> json {
        return settingsJson(require());
    }
);

static CommandRegistrar s_settingsSet(
    "level.settings.set",
    "Change start settings (any subset of the fields returned by level.settings.get).",
    true,
    [](json const& p) -> json {
        auto layer = requireEditable();
        auto s = layer->m_levelSettings;
        auto level = layer->m_level;
        if (p.contains("gamemode")) s->m_startMode = std::clamp(p["gamemode"].get<int>(), 0, 7);
        if (p.contains("speed")) s->m_startSpeed = static_cast<Speed>(std::clamp(p["speed"].get<int>(), 0, 4));
        if (p.contains("mini")) s->m_startMini = p["mini"].get<bool>();
        if (p.contains("dual")) s->m_startDual = p["dual"].get<bool>();
        if (p.contains("twoPlayer")) s->m_twoPlayerMode = p["twoPlayer"].get<bool>();
        if (p.contains("platformer")) s->m_platformerMode = p["platformer"].get<bool>();
        if (p.contains("mirror")) s->m_mirrorMode = p["mirror"].get<bool>();
        if (p.contains("rotateGameplay")) s->m_rotateGameplay = p["rotateGameplay"].get<bool>();
        if (p.contains("reverseGameplay")) s->m_reverseGameplay = p["reverseGameplay"].get<bool>();
        if (p.contains("flipGravity")) s->m_isFlipped = p["flipGravity"].get<bool>();
        if (p.contains("songOffset")) s->m_songOffset = p["songOffset"].get<float>();
        if (p.contains("fadeIn")) s->m_fadeIn = p["fadeIn"].get<bool>();
        if (p.contains("fadeOut")) s->m_fadeOut = p["fadeOut"].get<bool>();
        if (p.contains("background")) s->m_backgroundIndex = std::max(1, p["background"].get<int>());
        if (p.contains("ground")) s->m_groundIndex = std::max(1, p["ground"].get<int>());
        if (p.contains("middleground")) s->m_middleGroundIndex = std::max(0, p["middleground"].get<int>());
        if (p.contains("groundLine")) s->m_groundLineIndex = std::max(1, p["groundLine"].get<int>());
        if (p.contains("font")) s->m_fontIndex = std::max(0, p["font"].get<int>());
        if (level) {
            if (p.contains("songId")) level->m_songID = std::max(0, p["songId"].get<int>());
            if (p.contains("audioTrack")) level->m_audioTrack = std::max(0, p["audioTrack"].get<int>());
            if (p.contains("name")) level->m_levelName = p["name"].get<std::string>();
            if (p.contains("description")) level->m_levelDesc = p["description"].get<std::string>();
        }
        layer->levelSettingsUpdated();
        notifyActivity("MCP: level settings updated");
        return settingsJson(layer);
    }
);

static CommandRegistrar s_colorsGet(
    "colors.get",
    "Read color channels. ids=[...] for specific channels (1-999 and 1000-1014 specials); without ids returns every channel defined in the level header.",
    false,
    [](json const& p) -> json {
        auto layer = require();
        auto manager = layer->m_levelSettings->m_effectManager;
        if (!manager) throw CommandError("level has no effect manager");
        std::set<int> ids;
        if (p.contains("ids")) {
            for (auto const& v : p["ids"]) ids.insert(v.get<int>());
        }
        else {
            ids = headerColorIds(layer->m_levelSettings->getSaveString());
        }
        json out = json::array();
        for (int id : ids) {
            if (auto action = manager->getColorAction(id)) out.push_back(colorJson(id, action));
        }
        return json{{"colors", std::move(out)}};
    }
);

static CommandRegistrar s_colorsSet(
    "colors.set",
    "Set one or more color channels: {colors:[{id, r,g,b | hex, opacity(0-1), blending, playerColor(0/1/2), copyId, copyOpacity, hsv{h,s,v,sAbsolute,vAbsolute}}]}.",
    true,
    [](json const& p) -> json {
        auto layer = requireEditable();
        auto manager = layer->m_levelSettings->m_effectManager;
        if (!manager) throw CommandError("level has no effect manager");
        json list = p.contains("colors") ? p["colors"] : json::array({p});
        json out = json::array();
        for (auto const& c : list) {
            int id = c.value("id", 0);
            if (id < 1 || id > 1101) throw CommandError("color channel id must be in [1, 1101]");
            auto action = manager->getColorAction(id);
            if (!action) throw CommandError("could not get color channel " + std::to_string(id));
            applyColor(action, c);
            manager->colorActionChanged(action);
            // The live manager drives what the editor displays; keep it in sync.
            if (layer->m_effectManager && layer->m_effectManager != manager) {
                if (auto live = layer->m_effectManager->getColorAction(id)) {
                    applyColor(live, c);
                    layer->m_effectManager->colorActionChanged(live);
                }
            }
            out.push_back(colorJson(id, action));
        }
        layer->updateLevelColors();
        notifyActivity(fmt::format("MCP: {} color channel(s) updated", out.size()));
        return json{{"colors", std::move(out)}};
    }
);

static CommandRegistrar s_levelString(
    "level.string.get",
    "Full uncompressed level string (header;object;object;...). headerOnly=true returns just the header.",
    false,
    [](json const& p) -> json {
        auto layer = require();
        if (param<bool>(p, "headerOnly", false)) {
            return json{{"header", layer->m_levelSettings->getSaveString()}};
        }
        auto str = layer->getLevelString();
        return json{{"levelString", str}, {"length", str.size()}};
    }
);

static CommandRegistrar s_freeIds(
    "ids.free",
    "Next unused ids: {type: group|item|block|color, count=1, exclude=[]}.",
    false,
    [](json const& p) -> json {
        auto layer = require();
        auto type = param<std::string>(p, "type", "group");
        int count = std::clamp(param<int>(p, "count", 1), 1, 1000);
        std::unordered_set<int> exclude;
        if (p.contains("exclude")) {
            for (auto const& v : p["exclude"]) exclude.insert(v.get<int>());
        }
        json ids = json::array();
        if (type == "color") {
            std::set<int> used = headerColorIds(layer->m_levelSettings->getSaveString());
            for (auto obj : allObjects(layer)) {
                if (obj->m_baseColor) used.insert(obj->m_baseColor->m_colorID);
                if (obj->m_detailColor) used.insert(obj->m_detailColor->m_colorID);
                // Color triggers store their target channel in the target-group field.
                if (obj->m_objectID == 899) {
                    if (auto effect = typeinfo_cast<EffectGameObject*>(obj)) used.insert(effect->m_targetGroupID);
                }
            }
            for (int id = 1; id < 1000 && static_cast<int>(ids.size()) < count; id++) {
                if (!used.contains(id) && !exclude.contains(id)) ids.push_back(id);
            }
            return json{{"type", type}, {"ids", std::move(ids)}};
        }
        for (int i = 0; i < count; i++) {
            int id = 0;
            if (type == "group") id = layer->getNextFreeGroupID(exclude);
            else if (type == "item") id = layer->getNextFreeItemID(exclude);
            else if (type == "block") id = layer->getNextFreeBlockID(exclude);
            else throw CommandError("type must be group, item, block or color");
            if (id <= 0) break;
            ids.push_back(id);
            exclude.insert(id);
        }
        return json{{"type", type}, {"ids", std::move(ids)}};
    }
);

static CommandRegistrar s_levels(
    "level.list",
    "Local (created) levels, usable with editor.open.",
    false,
    [](json const&) -> json {
        json out = json::array();
        auto levels = LocalLevelManager::get()->m_localLevels;
        if (levels) {
            for (unsigned i = 0; i < levels->count(); i++) {
                auto level = typeinfo_cast<GJGameLevel*>(levels->objectAtIndex(i));
                if (!level) continue;
                out.push_back({
                    {"index", i},
                    {"name", std::string(level->m_levelName)},
                    {"objects", static_cast<int>(level->m_objectCount)},
                    {"songId", level->m_songID},
                    {"audioTrack", level->m_audioTrack},
                });
            }
        }
        return json{{"levels", std::move(out)}};
    }
);

static CommandRegistrar s_open(
    "editor.open",
    "From the menus, open a local level in the editor: {name} or {index}, or {create:true, name} for a new level.",
    true,
    [](json const& p) -> json {
        if (LevelEditorLayer::get() || PlayLayer::get()) {
            throw CommandError("already inside a level; exit to the menus first (save your work in the editor)");
        }
        GJGameLevel* level = nullptr;
        if (param<bool>(p, "create", false)) {
            level = GameLevelManager::sharedState()->createNewLevel();
            if (!level) throw CommandError("could not create a new level");
            if (p.contains("name")) level->m_levelName = p["name"].get<std::string>();
        }
        else {
            auto levels = LocalLevelManager::get()->m_localLevels;
            if (!levels || levels->count() == 0) throw CommandError("no local levels");
            if (p.contains("index")) {
                auto index = p["index"].get<unsigned>();
                if (index >= levels->count()) throw CommandError("level index out of range");
                level = typeinfo_cast<GJGameLevel*>(levels->objectAtIndex(index));
            }
            else if (p.contains("name")) {
                auto wanted = lower(p["name"].get<std::string>());
                for (unsigned i = 0; i < levels->count() && !level; i++) {
                    auto candidate = typeinfo_cast<GJGameLevel*>(levels->objectAtIndex(i));
                    if (candidate && lower(std::string(candidate->m_levelName)) == wanted) level = candidate;
                }
            }
            if (!level) throw CommandError("level not found (use level.list)");
        }
        auto scene = LevelEditorLayer::scene(level, false);
        CCDirector::sharedDirector()->replaceScene(CCTransitionFade::create(0.5f, scene));
        return json{{"opening", std::string(level->m_levelName)}};
    }
);
