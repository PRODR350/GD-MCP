#pragma once

// Plain C++ interface: no Geode / cocos / windows headers may leak through here.
#include <functional>
#include <string>
#include <utility>
#include <vector>

namespace gdmcp::http {
    struct Request {
        std::string method;
        std::string path;
        std::string body;
        std::string authorization;
        std::string remoteAddr;
    };

    struct Response {
        int status = 200;
        std::string body;
        std::string contentType = "application/json";
        std::vector<std::pair<std::string, std::string>> headers;
    };

    using Handler = std::function<Response(Request const&)>;

    // Binds synchronously (so port errors are reported), then serves on a background thread.
    bool start(std::string const& host, int port, Handler handler, std::string& error);
    // Non-blocking: never joins, so it is safe to call from the game thread while
    // worker threads are waiting on it.
    void stop();
    bool isRunning();
    std::string const& boundHost();
    int boundPort();
}
