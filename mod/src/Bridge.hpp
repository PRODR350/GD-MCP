#pragma once

#include <nlohmann/json.hpp>

#include <functional>
#include <stdexcept>
#include <string>
#include <vector>

#include "http/HttpServer.hpp"

namespace gdmcp {
    using json = nlohmann::json;

    // Thrown by commands; turned into {"ok":false,"error":...}.
    struct CommandError : std::runtime_error {
        using std::runtime_error::runtime_error;
    };

    // Lets asynchronous commands (screenshots, frame waits) answer later, still on the main thread.
    class Responder {
    public:
        using Sink = std::function<void(http::Response)>;
        explicit Responder(Sink sink) : m_sink(std::move(sink)) {}

        void ok(json result) const;
        void fail(std::string const& message) const;
        void raw(http::Response response) const;

    private:
        Sink m_sink;
    };

    using SyncCommand = std::function<json(json const& params)>;
    using AsyncCommand = std::function<void(json const& params, Responder responder)>;

    struct CommandInfo {
        std::string name;
        std::string description;
        bool mutates = false;
        SyncCommand sync;
        AsyncCommand async;
    };

    void registerCommand(CommandInfo info);
    std::vector<CommandInfo const*> listCommands();

    // Static registration helper used by the command translation units.
    struct CommandRegistrar {
        CommandRegistrar(std::string name, std::string description, bool mutates, SyncCommand cmd);
        CommandRegistrar(std::string name, std::string description, bool mutates, AsyncCommand cmd);
    };

    // Entry point for the HTTP thread.
    http::Response handleHttpRequest(http::Request const& request);

    // Settings mirrored for the HTTP threads (written on the main thread).
    void setAuthToken(std::string token);
    void setRequestTimeout(int seconds);
    void setNotificationsEnabled(bool enabled);

    // Throttled on-screen notification (main thread only).
    void notifyActivity(std::string const& text);
}
