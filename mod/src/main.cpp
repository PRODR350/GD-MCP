#include <Geode/Geode.hpp>
#include <Geode/loader/GameEvent.hpp>
#include <Geode/loader/SettingV3.hpp>
#include <Geode/ui/Notification.hpp>

#include "Bridge.hpp"
#include "http/HttpServer.hpp"

using namespace geode::prelude;

namespace {
    void restartServer() {
        gdmcp::http::stop();
        auto mod = Mod::get();
        gdmcp::setAuthToken(mod->getSettingValue<std::string>("auth-token"));
        gdmcp::setRequestTimeout(static_cast<int>(mod->getSettingValue<int64_t>("request-timeout")));
        gdmcp::setNotificationsEnabled(mod->getSettingValue<bool>("show-notifications"));

        if (!mod->getSettingValue<bool>("enabled")) {
            log::info("GD MCP bridge disabled in settings");
            return;
        }
        auto host = mod->getSettingValue<std::string>("bind-address");
        if (host.empty()) host = "127.0.0.1";
        int port = static_cast<int>(mod->getSettingValue<int64_t>("port"));

        std::string error;
        if (gdmcp::http::start(host, port, gdmcp::handleHttpRequest, error)) {
            log::info("GD MCP bridge listening on http://{}:{}", host, port);
        }
        else {
            log::error("GD MCP bridge failed to start: {}", error);
            Notification::create("GD MCP: " + error, NotificationIcon::Error, 4.f)->show();
        }
    }
}

$on_mod(Loaded) {
    restartServer();

    listenForSettingChanges<bool>("enabled", [](bool) { restartServer(); });
    listenForSettingChanges<int64_t>("port", [](int64_t) { restartServer(); });
    listenForSettingChanges<std::string>("bind-address", [](std::string) { restartServer(); });
    listenForSettingChanges<std::string>("auth-token", [](std::string token) { gdmcp::setAuthToken(token); });
    listenForSettingChanges<int64_t>("request-timeout", [](int64_t value) {
        gdmcp::setRequestTimeout(static_cast<int>(value));
    });
    listenForSettingChanges<bool>("show-notifications", [](bool value) { gdmcp::setNotificationsEnabled(value); });
}

$on_game(Exiting) {
    gdmcp::http::stop();
}
