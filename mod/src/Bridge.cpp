#include "Bridge.hpp"

#include <Geode/Geode.hpp>
#include <Geode/ui/Notification.hpp>

#include <atomic>
#include <chrono>
#include <future>
#include <map>
#include <memory>
#include <mutex>

using namespace geode::prelude;

namespace gdmcp {
    namespace {
        std::map<std::string, CommandInfo>& registry() {
            static std::map<std::string, CommandInfo> commands;
            return commands;
        }

        std::mutex g_settingsMutex;
        std::string g_authToken;
        std::atomic<int> g_timeoutSeconds = 60;
        std::atomic<bool> g_notifications = true;

        http::Response jsonResponse(int status, json const& body) {
            http::Response res;
            res.status = status;
            res.body = body.dump(-1, ' ', false, json::error_handler_t::replace);
            return res;
        }

        http::Response okResponse(json result) {
            return jsonResponse(200, json{{"ok", true}, {"result", std::move(result)}});
        }

        http::Response errorResponse(std::string const& message, int status = 200) {
            return jsonResponse(status, json{{"ok", false}, {"error", message}});
        }

        // Runs a synchronous command; any exception becomes an error object.
        json runSync(CommandInfo const& cmd, json const& params, bool& ok) {
            try {
                ok = true;
                return cmd.sync(params);
            }
            catch (std::exception const& e) {
                ok = false;
                return e.what();
            }
        }

        // Executed on the main thread. `send` must be called exactly once.
        void dispatch(json const& request, Responder::Sink send) {
            if (request.contains("batch")) {
                // Batches run in a single frame so that complex builds are applied atomically.
                auto const& items = request["batch"];
                if (!items.is_array()) return send(errorResponse("'batch' must be an array"));
                bool stopOnError = request.value("stopOnError", true);
                json results = json::array();
                for (auto const& item : items) {
                    auto method = item.value("method", std::string());
                    auto it = registry().find(method);
                    if (it == registry().end()) {
                        results.push_back({{"ok", false}, {"error", "unknown method '" + method + "'"}});
                        if (stopOnError) break;
                        continue;
                    }
                    if (!it->second.sync) {
                        results.push_back({{"ok", false}, {"error", "'" + method + "' cannot be used inside a batch"}});
                        if (stopOnError) break;
                        continue;
                    }
                    bool ok = false;
                    auto value = runSync(it->second, item.value("params", json::object()), ok);
                    if (ok) results.push_back({{"ok", true}, {"result", std::move(value)}});
                    else results.push_back({{"ok", false}, {"error", std::move(value)}});
                    if (!ok && stopOnError) break;
                }
                return send(okResponse(std::move(results)));
            }

            auto method = request.value("method", std::string());
            auto it = registry().find(method);
            if (it == registry().end()) {
                return send(errorResponse("unknown method '" + method + "'"));
            }
            auto params = request.value("params", json::object());
            if (it->second.async) {
                try {
                    it->second.async(params, Responder(send));
                }
                catch (std::exception const& e) {
                    send(errorResponse(e.what()));
                }
                return;
            }
            bool ok = false;
            auto value = runSync(it->second, params, ok);
            send(ok ? okResponse(std::move(value)) : errorResponse(value.get<std::string>()));
        }

        // Blocks the calling HTTP worker until the main thread answered.
        http::Response runOnMainThread(json request) {
            auto promise = std::make_shared<std::promise<http::Response>>();
            auto future = promise->get_future();
            auto answered = std::make_shared<std::atomic<bool>>(false);

            Responder::Sink send = [promise, answered](http::Response response) {
                if (!answered->exchange(true)) promise->set_value(std::move(response));
            };

            geode::queueInMainThread([request = std::move(request), send]() {
                try {
                    dispatch(request, send);
                }
                catch (std::exception const& e) {
                    send(errorResponse(std::string("internal: ") + e.what()));
                }
            });

            if (future.wait_for(std::chrono::seconds(g_timeoutSeconds.load())) != std::future_status::ready) {
                answered->store(true);
                return errorResponse("timed out waiting for the game main thread (is the game frozen or minimized?)", 504);
            }
            return future.get();
        }

        bool authorized(http::Request const& req) {
            std::lock_guard lock(g_settingsMutex);
            if (g_authToken.empty()) return true;
            return req.authorization == "Bearer " + g_authToken;
        }
    }

    void Responder::ok(json result) const {
        m_sink(okResponse(std::move(result)));
    }

    void Responder::fail(std::string const& message) const {
        m_sink(errorResponse(message));
    }

    void Responder::raw(http::Response response) const {
        m_sink(std::move(response));
    }

    void registerCommand(CommandInfo info) {
        auto name = info.name;
        registry()[name] = std::move(info);
    }

    std::vector<CommandInfo const*> listCommands() {
        std::vector<CommandInfo const*> out;
        for (auto const& [_, info] : registry()) out.push_back(&info);
        return out;
    }

    CommandRegistrar::CommandRegistrar(std::string name, std::string description, bool mutates, SyncCommand cmd) {
        CommandInfo info;
        info.name = std::move(name);
        info.description = std::move(description);
        info.mutates = mutates;
        info.sync = std::move(cmd);
        registerCommand(std::move(info));
    }

    CommandRegistrar::CommandRegistrar(std::string name, std::string description, bool mutates, AsyncCommand cmd) {
        CommandInfo info;
        info.name = std::move(name);
        info.description = std::move(description);
        info.mutates = mutates;
        info.async = std::move(cmd);
        registerCommand(std::move(info));
    }

    http::Response handleHttpRequest(http::Request const& req) {
        if (!authorized(req)) {
            return errorResponse("unauthorized: missing or wrong bearer token (GD_MCP_TOKEN)", 401);
        }
        if (req.method == "GET" && (req.path == "/" || req.path == "/health")) {
            // Answered from the HTTP thread: lets the MCP server detect a frozen game.
            return okResponse(json{
                {"name", "GD MCP Bridge"},
                {"protocol", 1},
            });
        }
        if (req.method != "POST" || req.path != "/rpc") {
            return errorResponse("not found: use POST /rpc", 404);
        }
        json request;
        try {
            request = json::parse(req.body);
        }
        catch (std::exception const& e) {
            return errorResponse(std::string("invalid JSON: ") + e.what(), 400);
        }
        if (!request.is_object()) return errorResponse("request must be a JSON object", 400);
        return runOnMainThread(std::move(request));
    }

    void setAuthToken(std::string token) {
        std::lock_guard lock(g_settingsMutex);
        g_authToken = std::move(token);
    }

    void setRequestTimeout(int seconds) {
        g_timeoutSeconds = std::max(1, seconds);
    }

    void setNotificationsEnabled(bool enabled) {
        g_notifications = enabled;
    }

    void notifyActivity(std::string const& text) {
        if (!g_notifications) return;
        static auto last = std::chrono::steady_clock::time_point{};
        auto now = std::chrono::steady_clock::now();
        if (now - last < std::chrono::milliseconds(1500)) return;
        last = now;
        Notification::create(text, NotificationIcon::Success, 1.2f)->show();
    }
}
