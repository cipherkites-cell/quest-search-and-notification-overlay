#include "SafeAccess.h"

#include <REL/Module.h>
#include <REL/Offset2ID.h>

#include <unordered_map>

namespace
{
    // Same values Capture.cpp uses for its own Readable(): MEMORY_BASIC_INFORMATION.state / .protect masks.
    constexpr std::uint32_t kMemCommit = 0x1000;
    constexpr std::uint32_t kPageNoAccess = 0x01;
    constexpr std::uint32_t kPageGuard = 0x100;

    const std::unordered_map<std::uint64_t, std::size_t>& Table()
    {
        static const auto table = [] {
            std::unordered_map<std::uint64_t, std::size_t> m;
            try {
                const REL::Offset2ID ids;  // every (id, offset) the loaded Address Library has; never fatal
                m.reserve(ids.size());
                for (const auto& e : ids) {
                    m.emplace(e.id, e.offset);
                }
            } catch (...) {
            }
            return m;
        }();
        return table;
    }
}

namespace QSO::Safe
{
    std::optional<std::uintptr_t> Offset(std::uint64_t a_id)
    {
        const auto& table = Table();
        const auto  it = table.find(a_id);
        if (it == table.end()) {
            return std::nullopt;
        }
        return it->second;
    }

    std::optional<std::uintptr_t> Address(std::uint64_t a_id)
    {
        const auto offset = Offset(a_id);
        if (!offset) {
            return std::nullopt;
        }
        return REL::Module::get().base() + *offset;
    }

    std::size_t IdCount() { return Table().size(); }

    bool Readable(std::uintptr_t a_at, std::size_t a_count)
    {
        REX::W32::MEMORY_BASIC_INFORMATION info{};
        if (!REX::W32::VirtualQuery(reinterpret_cast<const void*>(a_at), &info, sizeof(info))) {
            return false;
        }
        if (info.state != kMemCommit || (info.protect & kPageNoAccess) || (info.protect & kPageGuard)) {
            return false;
        }
        const auto end = reinterpret_cast<std::uintptr_t>(info.baseAddress) + info.regionSize;
        return a_at + a_count <= end;
    }
}
