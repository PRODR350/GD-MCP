#pragma once

#include <nlohmann/json.hpp>

#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace gdmcp::objstr {
    // Ordered key/value list of one object ("1,1,2,15,3,15").
    using Props = std::vector<std::pair<std::string, std::string>>;

    Props parse(std::string_view object);
    std::string serialize(Props const& props);

    std::optional<std::string> get(Props const& props, std::string_view key);
    void set(Props& props, std::string const& key, std::string value);
    void remove(Props& props, std::string_view key);

    double getNumber(Props const& props, std::string_view key, double fallback);

    std::vector<int> parseGroups(std::string_view groups);
    std::string joinGroups(std::vector<int> const& groups);

    // JSON scalar -> GD value text (bool -> 0/1, integral numbers without decimals).
    std::string toValue(nlohmann::json const& value);

    std::vector<std::string_view> splitObjects(std::string_view str);
}
