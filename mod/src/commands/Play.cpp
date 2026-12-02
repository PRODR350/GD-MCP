#include "../DownKey.hpp"
#include "../util/Editor.hpp"

#include <algorithm>
#include <chrono>
#include <cmath>
#include <memory>
#include <optional>

using namespace geode::prelude;
using namespace gdmcp;
using namespace gdmcp::editor;

namespace {
    using Clock = std::chrono::steady_clock;
    constexpr int DOWN = 4;

    int buttonId(std::string const& name) {
        if (name == "jump") return 1;
        if (name == "left") return 2;
        if (name == "right") return 3;
        if (name == "down") return DOWN;
        throw CommandError("button must be jump, left, right or down");
    }

    // "down" is not a GD button: a press spawns the down-group like the Down key does, a release does nothing.
    void press(LevelEditorLayer* layer, bool down, int button, bool player1) {
        if (button == DOWN) {
            if (down) pressDown(layer);
        }
        else layer->handleButton(down, button, player1);
    }

    char const* modeName(PlayerObject* p) {
        if (p->m_isShip) return "ship";
        if (p->m_isBall) return "ball";
        if (p->m_isBird) return "ufo";
        if (p->m_isDart) return "wave";
        if (p->m_isRobot) return "robot";
        if (p->m_isSpider) return "spider";
        if (p->m_isSwing) return "swing";
        return "cube";
    }

    double round2(double v) { return std::round(v * 100.0) / 100.0; }

    json playerJson(PlayerObject* p) {
        auto pos = toLevel(p->getPosition());
        return json{
            {"x", round2(pos.x)}, {"y", round2(pos.y)},
            {"vx", round2(p->m_platformerXVelocity)}, {"vy", round2(p->m_yVelocity)},
            {"onGround", p->m_isOnGround}, {"dead", p->m_isDead},
            {"upsideDown", p->m_isUpsideDown}, {"sideways", p->m_isSideways},
            {"goingLeft", p->m_isGoingLeft}, {"mode", modeName(p)},
        };
    }

    std::vector<int> intList(json const& p, char const* key) {
        std::vector<int> out;
        if (p.contains(key) && p[key].is_array()) {
            for (auto const& v : p[key]) out.push_back(v.get<int>());
        }
        return out;
    }

    // Item / timer values (getItemValue type 1 = item, 2 = timer, 3 = points).
    json valuesJson(LevelEditorLayer* layer, std::vector<int> const& ids, int type) {
        json out = json::object();
        for (int id : ids) out[std::to_string(id)] = round2(layer->getItemValue(type, id));
        return out;
    }

    json objectsJson(LevelEditorLayer* layer, std::vector<int> const& uids) {
        json out = json::object();
        if (uids.empty()) return out;
        auto map = uidMap(layer);
        for (int uid : uids) {
            auto it = map.find(uid);
            if (it == map.end()) continue;
            auto obj = it->second;
            auto pos = toLevel(obj->getPosition());
            out[std::to_string(uid)] = json{
                {"x", round2(pos.x)}, {"y", round2(pos.y)},
                {"rotation", round2(obj->getRotation())},
                {"visible", obj->isVisible()}, {"opacity", obj->getOpacity()},
            };
        }
        return out;
    }

    bool isPlaying(LevelEditorLayer* layer) {
        return layer && layer->m_playbackMode == PlaybackMode::Playing && layer->m_player1;
    }

    struct Step {
        double t;
        int button;
        bool down;
        bool player1;
    };

    struct Script {
        std::vector<Step> steps;
        size_t next = 0;
        double duration = 5;
        double sampleEvery = 0.1;
        double nextSample = 0;
        bool stopOnDeath = true;
        bool stopAtEnd = true;
        std::vector<int> items, timers, uids;
        Clock::time_point start;
        bool started = false;
        int waitFrames = 0;
        bool held[2][4] = {};
        json samples = json::array();
        json events = json::array();
        double minX = 1e9, maxX = -1e9, minY = 1e9, maxY = -1e9;
        std::optional<Responder> responder;
    };

    json sampleJson(LevelEditorLayer* layer, Script const& s, double t) {
        auto sample = playerJson(layer->m_player1);
        sample["t"] = round2(t);
        if (!s.items.empty()) sample["items"] = valuesJson(layer, s.items, 1);
        if (!s.timers.empty()) sample["timers"] = valuesJson(layer, s.timers, 2);
        if (!s.uids.empty()) sample["objects"] = objectsJson(layer, s.uids);
        return sample;
    }

    void finish(std::shared_ptr<Script> s, LevelEditorLayer* layer, std::string const& reason, double t) {
        json result{
            {"reason", reason},
            {"time", round2(t)},
            {"bounds", {{"minX", round2(s->minX)}, {"maxX", round2(s->maxX)}, {"minY", round2(s->minY)}, {"maxY", round2(s->maxY)}}},
            {"events", s->events},
            {"samples", s->samples},
        };
        if (isPlaying(layer)) {
            for (int pl = 0; pl < 2; pl++) {
                for (int b = 1; b <= 3; b++) {
                    if (s->held[pl][b]) layer->handleButton(false, b, pl == 0);
                }
            }
            result["final"] = sampleJson(layer, *s, t);
            if (s->stopAtEnd) layer->m_editorUI->onStopPlaytest(nullptr);
        }
        s->responder->ok(std::move(result));
    }

    // One frame of a running script; re-queues itself until the script ends.
    void tick(std::shared_ptr<Script> s) {
        auto layer = LevelEditorLayer::get();
        if (!s->started) {
            if (!layer) return s->responder->fail("the editor closed before the script started");
            if (!isPlaying(layer) || s->waitFrames > 0) {
                s->waitFrames--;
                if (s->waitFrames < -120) return s->responder->fail("the playtest did not start");
                geode::queueInMainThread([s] { tick(s); });
                return;
            }
            s->started = true;
            s->start = Clock::now();
        }
        double t = std::chrono::duration<double>(Clock::now() - s->start).count();
        if (!isPlaying(layer)) {
            s->events.push_back(json{{"t", round2(t)}, {"type", "stopped"}});
            return finish(s, layer, "stopped", t);
        }

        while (s->next < s->steps.size() && s->steps[s->next].t <= t) {
            auto const& step = s->steps[s->next++];
            press(layer, step.down, step.button, step.player1);
            if (step.button != DOWN) s->held[step.player1 ? 0 : 1][step.button] = step.down;
        }

        auto player = layer->m_player1;
        auto pos = toLevel(player->getPosition());
        s->minX = std::min<double>(s->minX, pos.x);
        s->maxX = std::max<double>(s->maxX, pos.x);
        s->minY = std::min<double>(s->minY, pos.y);
        s->maxY = std::max<double>(s->maxY, pos.y);

        if (player->m_isDead) {
            s->events.push_back(json{{"t", round2(t)}, {"type", "death"}, {"x", round2(pos.x)}, {"y", round2(pos.y)}});
            s->samples.push_back(sampleJson(layer, *s, t));
            if (s->stopOnDeath) return finish(s, layer, "death", t);
        }
        if (t >= s->nextSample) {
            s->samples.push_back(sampleJson(layer, *s, t));
            s->nextSample = t + s->sampleEvery;
        }
        if (t >= s->duration) return finish(s, layer, "duration", t);
        geode::queueInMainThread([s] { tick(s); });
    }
}

static CommandRegistrar s_playState(
    "play.state",
    "Editor playtest state: playback mode, level time, player1/player2 (x, y, vx, vy, onGround, dead, upsideDown, sideways, goingLeft, mode), "
    "optional {items:[ids], timers:[ids], uids:[object uids]} live values.",
    false,
    [](json const& p) -> json {
        auto layer = require();
        json out{
            {"playback", static_cast<int>(layer->m_playbackMode)},
            {"platformer", layer->m_isPlatformer},
            {"levelTime", round2(layer->m_gameState.m_levelTime)},
        };
        if (layer->m_playbackMode != PlaybackMode::Not && layer->m_player1) {
            out["player1"] = playerJson(layer->m_player1);
            if (layer->m_player2) out["player2"] = playerJson(layer->m_player2);
        }
        out["items"] = valuesJson(layer, intList(p, "items"), 1);
        out["timers"] = valuesJson(layer, intList(p, "timers"), 2);
        out["objects"] = objectsJson(layer, intList(p, "uids"));
        return out;
    }
);

static CommandRegistrar s_playInput(
    "play.input",
    "Press or release a player button during an editor playtest: {button: jump|left|right|down, down: bool, player2=false}. "
    "down spawns the mod's down-group (the Down key).",
    true,
    [](json const& p) -> json {
        auto layer = require();
        if (!isPlaying(layer)) throw CommandError("no running playtest (start one with editor.playtest)");
        int button = buttonId(param<std::string>(p, "button", "jump"));
        bool down = param<bool>(p, "down", true);
        bool player1 = !param<bool>(p, "player2", false);
        press(layer, down, button, player1);
        return json{{"button", button}, {"down", down}};
    }
);

static CommandRegistrar s_playScript(
    "play.script",
    "Runs a timed input script in an editor playtest and samples the player. {steps:[{t, button, down, player2}], "
    "duration (s, max 45), sample (s, default 0.1), items/timers/uids to sample, start=true (starts the playtest), "
    "stopOnDeath=true, stopAtEnd=true}. Returns samples, events (death/stopped) and bounds.",
    true,
    [](json const& p, Responder responder) {
        auto layer = require();
        auto s = std::make_shared<Script>();
        s->responder = responder;
        s->duration = std::clamp(param<double>(p, "duration", 5.0), 0.05, 45.0);
        s->sampleEvery = std::clamp(param<double>(p, "sample", 0.1), 0.0, 10.0);
        s->stopOnDeath = param<bool>(p, "stopOnDeath", true);
        s->stopAtEnd = param<bool>(p, "stopAtEnd", true);
        s->items = intList(p, "items");
        s->timers = intList(p, "timers");
        s->uids = intList(p, "uids");
        if (p.contains("steps") && p["steps"].is_array()) {
            for (auto const& st : p["steps"]) {
                s->steps.push_back(Step{
                    param<double>(st, "t", 0.0),
                    buttonId(param<std::string>(st, "button", "jump")),
                    param<bool>(st, "down", true),
                    !param<bool>(st, "player2", false),
                });
            }
        }
        std::stable_sort(s->steps.begin(), s->steps.end(), [](Step const& a, Step const& b) { return a.t < b.t; });
        if (param<bool>(p, "start", true) && layer->m_playbackMode == PlaybackMode::Not) {
            layer->m_editorUI->onPlaytest(nullptr);
            // Lets the playtest spawn the player and run its first physics step before inputs start.
            s->waitFrames = 3;
        }
        tick(s);
    }
);
