// Isolated translation unit (SKIP_PRECOMPILE_HEADERS): cpp-httplib includes winsock2/windows.h,
// which must not meet the Geode/cocos headers.
#ifdef _WIN32
    #ifdef _WIN32_WINNT
        #undef _WIN32_WINNT
    #endif
    #define _WIN32_WINNT 0x0A00
    #ifndef NOMINMAX
        #define NOMINMAX
    #endif
    #ifndef WIN32_LEAN_AND_MEAN
        #define WIN32_LEAN_AND_MEAN
    #endif
#endif

#define CPPHTTPLIB_THREAD_POOL_COUNT 4
#include <httplib.h>

#include "HttpServer.hpp"

#include <memory>
#include <mutex>
#include <thread>

namespace gdmcp::http {
    namespace {
        std::mutex g_mutex;
        std::shared_ptr<httplib::Server> g_server;
        std::string g_host;
        int g_port = 0;

        void apply(httplib::Response& out, Response const& in) {
            out.status = in.status;
            for (auto const& [key, value] : in.headers) {
                out.set_header(key, value);
            }
            out.set_content(in.body, in.contentType);
        }
    }

    bool start(std::string const& host, int port, Handler handler, std::string& error) {
        stop();
        std::lock_guard lock(g_mutex);

        auto server = std::make_shared<httplib::Server>();
        server->set_payload_max_length(512ull * 1024 * 1024);
        server->set_read_timeout(300, 0);
        server->set_write_timeout(300, 0);
        server->set_keep_alive_max_count(1000);

        auto wrap = [handler](httplib::Request const& req, httplib::Response& res) {
            Request request;
            request.method = req.method;
            request.path = req.path;
            request.body = req.body;
            request.authorization = req.get_header_value("Authorization");
            request.remoteAddr = req.remote_addr;
            try {
                apply(res, handler(request));
            }
            catch (std::exception const& e) {
                std::string msg = e.what();
                for (auto& c : msg) if (c == '"' || c == '\\' || static_cast<unsigned char>(c) < 0x20) c = '\'';
                res.status = 500;
                res.set_content(R"({"ok":false,"error":"internal: )" + msg + "\"}", "application/json");
            }
            catch (...) {
                res.status = 500;
                res.set_content(R"({"ok":false,"error":"internal error"})", "application/json");
            }
        };
        server->Get(R"(/.*)", wrap);
        server->Post(R"(/.*)", wrap);

        if (!server->bind_to_port(host, port)) {
            error = "could not bind " + host + ":" + std::to_string(port) + " (port already in use?)";
            return false;
        }
        g_server = server;
        g_host = host;
        g_port = port;
        // The thread owns a reference: stop() only closes the socket, the thread exits on its own.
        std::thread([server] { server->listen_after_bind(); }).detach();
        return true;
    }

    void stop() {
        std::shared_ptr<httplib::Server> server;
        {
            std::lock_guard lock(g_mutex);
            server = std::move(g_server);
            g_port = 0;
        }
        // httplib's stop() releases the socket even before the accept loop has started.
        if (server) server->stop();
    }

    bool isRunning() {
        std::lock_guard lock(g_mutex);
        return g_server != nullptr;
    }

    std::string const& boundHost() {
        return g_host;
    }

    int boundPort() {
        return g_port;
    }
}
