#include "ObjectString.hpp"

#include <algorithm>
#include <charconv>
#include <cmath>
#include <cstdio>
#include <stdexcept>

namespace gdmcp::objstr {
    Props parse(std::string_view object) {
        Props props;
        size_t pos = 0;
        while (pos <= object.size()) {
            auto keyEnd = object.find(',', pos);
            if (keyEnd == std::string_view::npos) break;
            auto valueEnd = object.find(',', keyEnd + 1);
            if (valueEnd == std::string_view::npos) valueEnd = object.size();
            auto key = object.substr(pos, keyEnd - pos);
            auto value = object.substr(keyEnd + 1, valueEnd - keyEnd - 1);
            if (!key.empty()) props.emplace_back(std::string(key), std::string(value));
            pos = valueEnd + 1;
        }
        return props;
    }

    std::string serialize(Props const& props) {
        std::string out;
        out.reserve(props.size() * 8);
        bool first = true;
        for (auto const& [key, value] : props) {
            if (!first) out += ',';
            first = false;
            out += key;
            out += ',';
            out += value;
        }
        return out;
    }

    std::optional<std::string> get(Props const& props, std::string_view key) {
        for (auto const& [k, v] : props) {
            if (k == key) return v;
        }
        return std::nullopt;
    }

    void set(Props& props, std::string const& key, std::string value) {
        for (auto& [k, v] : props) {
            if (k == key) {
                v = std::move(value);
                return;
            }
        }
        props.emplace_back(key, std::move(value));
    }

    void remove(Props& props, std::string_view key) {
        std::erase_if(props, [&](auto const& kv) { return kv.first == key; });
    }

    double getNumber(Props const& props, std::string_view key, double fallback) {
        auto value = get(props, key);
        if (!value || value->empty()) return fallback;
        try {
            return std::stod(*value);
        }
        catch (...) {
            return fallback;
        }
    }

    std::vector<int> parseGroups(std::string_view groups) {
        std::vector<int> out;
        size_t pos = 0;
        while (pos < groups.size()) {
            auto end = groups.find('.', pos);
            if (end == std::string_view::npos) end = groups.size();
            int id = 0;
            auto part = groups.substr(pos, end - pos);
            auto [ptr, ec] = std::from_chars(part.data(), part.data() + part.size(), id);
            if (ec == std::errc() && id > 0) out.push_back(id);
            pos = end + 1;
        }
        return out;
    }

    std::string joinGroups(std::vector<int> const& groups) {
        std::string out;
        for (size_t i = 0; i < groups.size(); i++) {
            if (i) out += '.';
            out += std::to_string(groups[i]);
        }
        return out;
    }

    std::string toValue(nlohmann::json const& value) {
        if (value.is_boolean()) return value.get<bool>() ? "1" : "0";
        if (value.is_number_integer()) return std::to_string(value.get<long long>());
        if (value.is_number_unsigned()) return std::to_string(value.get<unsigned long long>());
        if (value.is_number_float()) {
            double d = value.get<double>();
            if (!std::isfinite(d)) throw std::runtime_error("non-finite number");
            if (std::abs(d - std::round(d)) < 1e-9 && std::abs(d) < 1e15) {
                return std::to_string(static_cast<long long>(std::llround(d)));
            }
            char buf[64];
            std::snprintf(buf, sizeof(buf), "%.6f", d);
            std::string out = buf;
            while (!out.empty() && out.back() == '0') out.pop_back();
            if (!out.empty() && out.back() == '.') out.pop_back();
            return out;
        }
        if (value.is_string()) {
            auto str = value.get<std::string>();
            if (str.find(',') != std::string::npos || str.find(';') != std::string::npos) {
                throw std::runtime_error("object values cannot contain ',' or ';' (base64-encode text first)");
            }
            return str;
        }
        throw std::runtime_error("unsupported value type for an object property");
    }

    std::vector<std::string_view> splitObjects(std::string_view str) {
        std::vector<std::string_view> out;
        size_t pos = 0;
        while (pos < str.size()) {
            auto end = str.find(';', pos);
            if (end == std::string_view::npos) end = str.size();
            auto part = str.substr(pos, end - pos);
            if (!part.empty()) out.push_back(part);
            pos = end + 1;
        }
        return out;
    }
}
