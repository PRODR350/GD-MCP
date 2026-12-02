#include "../util/Editor.hpp"

#include <algorithm>
#include <cmath>
#include <memory>

using namespace geode::prelude;
using namespace gdmcp;
using namespace gdmcp::editor;

namespace {
    // Centers the editor view on a world position, optionally changing the zoom first.
    void setCamera(LevelEditorLayer* layer, std::optional<float> x, std::optional<float> y, std::optional<float> zoom) {
        auto ui = layer->m_editorUI;
        auto objLayer = layer->m_objectLayer;
        auto win = CCDirector::sharedDirector()->getWinSize();
        float scale = objLayer->getScale();
        auto pos = objLayer->getPosition();
        float cx = x.value_or((win.width / 2.f - pos.x) / scale);
        float cy = y ? toInternal(CCPoint(0, *y)).y : (win.height / 2.f - pos.y) / scale;
        if (zoom) {
            ui->updateZoom(std::clamp(*zoom, 0.1f, 4.f));
            scale = objLayer->getScale();
        }
        objLayer->setPosition(CCPoint(win.width / 2.f - cx * scale, win.height / 2.f - cy * scale));
    }

    std::optional<float> optFloat(json const& p, char const* key) {
        if (!p.contains(key) || p[key].is_null()) return std::nullopt;
        return p[key].get<float>();
    }

    // Runs `fn` after `frames` frames (queueInMainThread runs once per frame).
    void afterFrames(int frames, std::function<void()> fn) {
        if (frames <= 0) return fn();
        geode::queueInMainThread([frames, fn = std::move(fn)]() mutable {
            afterFrames(frames - 1, std::move(fn));
        });
    }

    std::string base64(unsigned char const* data, size_t size) {
        static constexpr char table[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        std::string out;
        out.reserve((size + 2) / 3 * 4);
        size_t i = 0;
        for (; i + 2 < size; i += 3) {
            unsigned v = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
            out += table[(v >> 18) & 63]; out += table[(v >> 12) & 63];
            out += table[(v >> 6) & 63]; out += table[v & 63];
        }
        if (i < size) {
            unsigned v = data[i] << 16;
            if (i + 1 < size) v |= data[i + 1] << 8;
            out += table[(v >> 18) & 63]; out += table[(v >> 12) & 63];
            out += (i + 1 < size) ? table[(v >> 6) & 63] : '=';
            out += '=';
        }
        return out;
    }
}

static CommandRegistrar s_cameraGet(
    "camera.get",
    "Editor camera: center x/y (world units), zoom and visible world rectangle.",
    false,
    [](json const&) -> json {
        auto layer = require();
        auto objLayer = layer->m_objectLayer;
        auto win = CCDirector::sharedDirector()->getWinSize();
        float scale = objLayer->getScale();
        auto pos = objLayer->getPosition();
        return json{
            {"x", (win.width / 2.f - pos.x) / scale},
            {"y", (win.height / 2.f - pos.y) / scale - kGroundOffset},
            {"zoom", scale},
            {"view", {
                {"x1", -pos.x / scale}, {"y1", -pos.y / scale - kGroundOffset},
                {"x2", (win.width - pos.x) / scale}, {"y2", (win.height - pos.y) / scale - kGroundOffset},
            }},
        };
    }
);

static CommandRegistrar s_cameraSet(
    "camera.set",
    "Move the editor camera: {x, y} world center and/or zoom (0.1-4).",
    false,
    [](json const& p) -> json {
        auto layer = require();
        setCamera(layer, optFloat(p, "x"), optFloat(p, "y"), optFloat(p, "zoom"));
        return json{{"zoom", layer->m_objectLayer->getScale()}};
    }
);

static CommandRegistrar s_undo(
    "editor.undo",
    "Undo the last editor action(s): {count=1}.",
    true,
    [](json const& p) -> json {
        auto layer = requireEditable();
        int count = std::clamp(param<int>(p, "count", 1), 1, 1000);
        int done = 0;
        for (; done < count && layer->m_undoObjects && layer->m_undoObjects->count() > 0; done++) {
            layer->m_editorUI->undoLastAction(nullptr);
        }
        refreshUI(layer);
        return json{{"undone", done}};
    }
);

static CommandRegistrar s_redo(
    "editor.redo",
    "Redo editor action(s): {count=1}.",
    true,
    [](json const& p) -> json {
        auto layer = requireEditable();
        int count = std::clamp(param<int>(p, "count", 1), 1, 1000);
        int done = 0;
        for (; done < count && layer->m_redoObjects && layer->m_redoObjects->count() > 0; done++) {
            layer->m_editorUI->redoLastAction(nullptr);
        }
        refreshUI(layer);
        return json{{"redone", done}};
    }
);

static CommandRegistrar s_save(
    "editor.save",
    "Save the level (like the pause menu 'Save'). toDisk=true also flushes local levels to disk.",
    true,
    [](json const& p) -> json {
        auto layer = requireEditable();
        bool saved = layer->saveLevel();
        if (param<bool>(p, "toDisk", true)) {
            LocalLevelManager::get()->save(true);
        }
        notifyActivity("MCP: level saved");
        return json{{"saved", saved}};
    }
);

static CommandRegistrar s_playtest(
    "editor.playtest",
    "Start or stop an editor playtest: {action: start|stop}.",
    true,
    [](json const& p) -> json {
        auto layer = require();
        auto action = param<std::string>(p, "action", "start");
        if (action == "start") {
            if (layer->m_playbackMode == PlaybackMode::Not) layer->m_editorUI->onPlaytest(nullptr);
        }
        else if (action == "stop") {
            if (layer->m_playbackMode != PlaybackMode::Not) layer->m_editorUI->onStopPlaytest(nullptr);
        }
        else {
            throw CommandError("action must be start or stop");
        }
        return json{{"playtest", static_cast<int>(layer->m_playbackMode)}};
    }
);

static CommandRegistrar s_catalog(
    "catalog.list",
    "Every object id known by this game version with its sprite frame name (ObjectToolbox). Optional {search} substring on frame names.",
    false,
    [](json const& p) -> json {
        auto toolbox = ObjectToolbox::sharedState();
        auto search = param<std::string>(p, "search", "");
        json out = json::array();
        for (auto const& [id, frame] : toolbox->m_allKeys) {
            if (!search.empty() && frame.find(search) == std::string::npos) continue;
            out.push_back(json::array({id, frame}));
        }
        return json{{"count", out.size()}, {"objects", std::move(out)}};
    }
);

static CommandRegistrar s_objectInfo(
    "object.info",
    "Instantiate an object id off-level and report its type, default layers/colors, size and default save string.",
    false,
    [](json const& p) -> json {
        int id = param<int>(p, "id", 0);
        auto toolbox = ObjectToolbox::sharedState();
        if (!toolbox->m_allKeys.contains(id)) throw CommandError("unknown object id " + std::to_string(id));
        auto obj = GameObject::createWithKey(id);
        if (!obj) throw CommandError("could not create object " + std::to_string(id));
        auto size = obj->getContentSize();
        json out = {
            {"id", id},
            {"frame", toolbox->m_allKeys[id]},
            {"type", static_cast<int>(obj->m_objectType)},
            {"trigger", obj->isTrigger()},
            {"width", size.width},
            {"height", size.height},
            {"gridSize", toolbox->gridNodeSizeForKey(id)},
            {"defaultZLayer", static_cast<int>(obj->m_defaultZLayer)},
            {"defaultZOrder", obj->m_defaultZOrder},
            {"color1", obj->m_baseColor ? obj->m_baseColor->m_defaultColorID : 0},
            {"color2", obj->m_detailColor ? obj->m_detailColor->m_defaultColorID : 0},
        };
        if (auto layer = LevelEditorLayer::get()) {
            out["saveString"] = obj->getSaveString(layer);
        }
        return out;
    }
);

static CommandRegistrar s_screenshot(
    "editor.screenshot",
    "Render the editor view to raw RGBA (base64). Params: width=1280 (px), hideUI=true, hideGrid=false, "
    "x/y/zoom (temporary camera, restored after), frames=2 (frames to wait after moving the camera).",
    false,
    AsyncCommand([](json const& p, Responder responder) {
        auto layer = require();
        int width = std::clamp(param<int>(p, "width", 1280), 64, 4096);
        bool hideUI = param<bool>(p, "hideUI", true);
        bool hideGrid = param<bool>(p, "hideGrid", false);
        auto x = optFloat(p, "x"), y = optFloat(p, "y"), zoom = optFloat(p, "zoom");
        bool moveCamera = x || y || zoom;
        int frames = std::clamp(param<int>(p, "frames", moveCamera ? 2 : 0), 0, 120);

        auto objLayer = layer->m_objectLayer;
        auto oldPos = objLayer->getPosition();
        float oldScale = objLayer->getScale();
        if (moveCamera) setCamera(layer, x, y, zoom);

        bool uiWasVisible = layer->m_editorUI->isVisible();
        bool gridWasVisible = layer->m_drawGridLayer && layer->m_drawGridLayer->isVisible();
        if (hideUI) layer->m_editorUI->setVisible(false);
        if (hideGrid && layer->m_drawGridLayer) layer->m_drawGridLayer->setVisible(false);

        Ref<LevelEditorLayer> keep = layer;
        afterFrames(frames, [=]() {
            auto restore = [&]() {
                if (keep->m_editorUI) keep->m_editorUI->setVisible(uiWasVisible);
                if (keep->m_drawGridLayer) keep->m_drawGridLayer->setVisible(gridWasVisible);
                if (moveCamera) {
                    keep->m_editorUI->updateZoom(oldScale);
                    keep->m_objectLayer->setPosition(oldPos);
                }
            };
            if (LevelEditorLayer::get() != keep.data()) {
                return responder.fail("the editor was closed before the screenshot was taken");
            }
            auto director = CCDirector::sharedDirector();
            auto scene = director->getRunningScene();
            auto win = director->getWinSize();
            float csf = director->getContentScaleFactor();
            // The rendered frame, read before restore() puts the user's camera back.
            float shotScale = keep->m_objectLayer->getScale();
            auto shotPos = keep->m_objectLayer->getPosition();
            int height = static_cast<int>(std::lround(width * win.height / win.width));
            int texW = std::max(1, static_cast<int>(std::lround(width / csf)));
            int texH = std::max(1, static_cast<int>(std::lround(height / csf)));

            auto rt = CCRenderTexture::create(texW, texH, kCCTexture2DPixelFormat_RGBA8888);
            if (!rt || !scene) {
                restore();
                return responder.fail("could not create a render texture");
            }
            // CCRenderTexture maps window pixels 1:1 onto the texture from its bottom-left corner, so a texture
            // smaller than the window only gets that corner: scale the scene around the origin to fit it whole.
            auto winPx = director->getWinSizeInPixels();
            auto oldAnchor = scene->getAnchorPoint();
            float oldScaleX = scene->getScaleX(), oldScaleY = scene->getScaleY();
            scene->setAnchorPoint(CCPointZero);
            scene->setScaleX(oldScaleX * texW * csf / winPx.width);
            scene->setScaleY(oldScaleY * texH * csf / winPx.height);
            rt->begin();
            scene->visit();
            rt->end();
            scene->setScaleX(oldScaleX);
            scene->setScaleY(oldScaleY);
            scene->setAnchorPoint(oldAnchor);
            auto image = rt->newCCImage(true);
            restore();
            if (!image || !image->getData()) {
                if (image) image->release();
                return responder.fail("could not read back the frame buffer");
            }
            int w = image->getWidth(), h = image->getHeight();
            auto data = base64(image->getData(), static_cast<size_t>(w) * h * 4);
            image->release();
            responder.ok(json{
                {"width", w},
                {"height", h},
                {"format", "rgba8"},
                {"data", std::move(data)},
                {"view", {
                    {"zoom", shotScale},
                    {"x1", -shotPos.x / shotScale}, {"y1", -shotPos.y / shotScale - kGroundOffset},
                    {"x2", (win.width - shotPos.x) / shotScale}, {"y2", (win.height - shotPos.y) / shotScale - kGroundOffset},
                }},
            });
        });
    })
);
