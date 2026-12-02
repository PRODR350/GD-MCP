#include <Geode/Geode.hpp>
#include <Geode/modify/PlayLayer.hpp>
#include <dankmeme.globed2/soft-link/API.hpp>

#include <cstdint>
#include <limits>

using namespace geode::prelude;

// A level can recolor the icon other Globed players see: items base, base+1, base+2 (setting "skin-items")
// hold the main, secondary and glow colors as 0xRRGGBB. 0 keeps the player's own color, a negative glow turns it off.
namespace {
    struct Request {
        int color1 = 0, color2 = 0, glow = 0;
        bool operator==(const Request&) const = default;
    };

    // Globed only carries palette indices: take the closest player color (weighted RGB distance).
    int nearestColor(int rgb) {
        auto gm = GameManager::get();
        int r = (rgb >> 16) & 255, g = (rgb >> 8) & 255, b = rgb & 255;
        int best = 0;
        int64_t bestDist = std::numeric_limits<int64_t>::max();
        for (int i = 0; i <= 106; i++) {
            auto c = gm->colorForIdx(i);
            int64_t dr = c.r - r, dg = c.g - g, db = c.b - b;
            int64_t dist = 2 * dr * dr + 4 * dg * dg + 3 * db * db;
            if (dist < bestDist) {
                bestDist = dist;
                best = i;
            }
        }
        return best;
    }

    // Globed reads the icons it sends from GameManager: swap the requested colors in, resend, swap back.
    // Both Globed calls read GameManager synchronously, so the player's saved colors never change.
    void sendIcons(const Request& req) {
        auto gm = GameManager::get();
        int color1 = gm->m_playerColor, color2 = gm->m_playerColor2, glowColor = gm->m_playerGlowColor;
        bool glow = gm->m_playerGlow;

        if (req.color1 > 0) gm->m_playerColor = nearestColor(req.color1);
        if (req.color2 > 0) gm->m_playerColor2 = nearestColor(req.color2);
        if (req.glow > 0) {
            gm->m_playerGlow = true;
            gm->m_playerGlowColor = nearestColor(req.glow);
        }
        else if (req.glow < 0) {
            gm->m_playerGlow = false;
        }

        globed::api::net::invalidateIcons();
        globed::api::game::updateLocalIcons();

        gm->m_playerColor = color1;
        gm->m_playerColor2 = color2;
        gm->m_playerGlowColor = glowColor;
        gm->m_playerGlow = glow;
    }
}

class $modify(SkinIconsPlayLayer, PlayLayer) {
    struct Fields {
        Request sent;
        bool connected = false;
        float wait = 0.f;
    };

    void postUpdate(float dt) {
        PlayLayer::postUpdate(dt);

        auto fields = m_fields.self();
        fields->wait -= dt;
        if (fields->wait > 0.f) return;
        fields->wait = 0.2f;

        int base = static_cast<int>(Mod::get()->getSettingValue<int64_t>("skin-items"));
        if (base <= 0 || !globed::api::available()) return;
        if (!globed::api::net::isConnected()) {
            fields->connected = false;
            return;
        }
        // a (re)connection sends the GameManager icons, so whatever was sent before is gone
        if (!fields->connected) {
            fields->connected = true;
            fields->sent = {};
        }

        // 0xFFFFFF < 2^24, so an RGB value survives getItemValue's float
        auto item = [&](int id) { return static_cast<int>(this->getItemValue(1, id)); };
        Request req{ item(base), item(base + 1), item(base + 2) };
        if (req == fields->sent) return;
        sendIcons(req);
        fields->sent = req;
    }

    // onExit covers every way out of the level (quit, edit from the pause menu...), not just onQuit
    void onExit() {
        auto fields = m_fields.self();
        if (fields->sent != Request{} && globed::api::available()) sendIcons({});
        fields->sent = {};
        PlayLayer::onExit();
    }
};
