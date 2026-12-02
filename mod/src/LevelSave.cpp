#include <Geode/Geode.hpp>
#include <Geode/modify/PlayLayer.hpp>

#include <cmath>
#include <cstdlib>
#include <map>

using namespace geode::prelude;

// GD keeps persistent items and timers (Item Persistence trigger) only while the level stays open. A level that sets
// item N (setting "save-item") above 0 gets them saved when the player leaves and put back the next time it is played.
namespace {
    struct Snapshot {
        std::map<int, int> items;
        std::map<int, long long> timers; // milliseconds
        bool empty() const { return items.empty() && timers.empty(); }
    };

    // online levels by ID, local ones (ID 0) by name
    std::string saveKey(GJGameLevel* level) {
        int id = level->m_levelID.value();
        return id > 0 ? fmt::format("save-{}", id) : fmt::format("save-local-{}", std::string(level->m_levelName));
    }

    // "i<id>=<count> t<id>=<ms> ...": integers only, so parsing never depends on the locale
    std::string encode(const Snapshot& s) {
        std::string out;
        for (auto& [id, v] : s.items) out += fmt::format("i{}={} ", id, v);
        for (auto& [id, ms] : s.timers) out += fmt::format("t{}={} ", id, ms);
        return out;
    }

    Snapshot decode(const std::string& str) {
        Snapshot s;
        const char* p = str.c_str();
        while (*p == 'i' || *p == 't') {
            char kind = *p++;
            char* end;
            long id = std::strtol(p, &end, 10);
            if (end == p || *end != '=') break;
            p = end + 1;
            long long v = std::strtoll(p, &end, 10);
            if (end == p) break;
            p = end;
            while (*p == ' ') p++;
            if (kind == 'i') s.items[static_cast<int>(id)] = static_cast<int>(v);
            else s.timers[static_cast<int>(id)] = v;
        }
        return s;
    }

    Snapshot snapshot(GJEffectManager* em) {
        Snapshot s;
        for (auto& [id, _] : em->m_persistentItemCountMap) {
            auto it = em->m_itemCountMap.find(id);
            s.items[id] = it != em->m_itemCountMap.end() ? it->second : 0;
        }
        for (int id : em->m_persistentTimerItemSet) {
            auto it = em->m_timerItemMap.find(id);
            if (it != em->m_timerItemMap.end()) s.timers[id] = std::llround(it->second.m_time * 1000.0);
        }
        return s;
    }

    // the state a restart inside the same visit would have: values in place and marked persistent
    void apply(GJEffectManager* em, const Snapshot& s) {
        for (auto& [id, v] : s.items) {
            em->m_itemCountMap[id] = v;
            em->m_persistentItemCountMap[id] = v;
        }
        for (auto& [id, ms] : s.timers) {
            auto it = em->m_timerItemMap.find(id);
            if (it == em->m_timerItemMap.end()) {
                TimerItem timer{};
                timer.m_itemID = id;
                timer.m_timeMod = 1.f;
                it = em->m_timerItemMap.emplace(id, timer).first;
            }
            it->second.m_time = ms / 1000.0;
            em->m_persistentTimerItemSet.insert(id);
        }
    }
}

class $modify(LevelSavePlayLayer, PlayLayer) {
    struct Fields {
        bool started = false;
        std::string key;
        Snapshot loaded;
        std::string stored;
        float wait = 0.f;
    };

    void resetLevel() {
        auto fields = m_fields.self();
        bool first = !fields->started;
        if (first) {
            fields->started = true;
            fields->key = saveKey(m_level);
            fields->stored = Mod::get()->getSavedValue<std::string>(fields->key, "");
            fields->loaded = decode(fields->stored);
            // before the first reset (it keeps persistent values, as on a restart) and again after it, in case it
            // cleared them: either way the level's start triggers find the saved values
            apply(m_effectManager, fields->loaded);
        }
        PlayLayer::resetLevel();
        if (first && !fields->loaded.empty()) {
            apply(m_effectManager, fields->loaded);
            this->refreshCounterLabels();
            this->updateTimerLabels();
        }
    }

    // nothing is written until the level turns the save item on, so a level quit during its first frames keeps its save
    void store() {
        auto fields = m_fields.self();
        int item = static_cast<int>(Mod::get()->getSettingValue<int64_t>("save-item"));
        if (!fields->started || item <= 0 || this->getItemValue(1, item) <= 0) return;
        auto snap = snapshot(m_effectManager);
        if (snap.empty()) return;
        auto data = encode(snap);
        if (data == fields->stored) return;
        fields->stored = data;
        Mod::get()->setSavedValue(fields->key, data);
        (void)Mod::get()->saveData();
    }

    void postUpdate(float dt) {
        PlayLayer::postUpdate(dt);
        auto fields = m_fields.self();
        fields->wait -= dt;
        if (fields->wait > 0.f) return;
        fields->wait = 1.f;
        this->store();
    }

    void onExit() {
        this->store();
        PlayLayer::onExit();
    }
};
