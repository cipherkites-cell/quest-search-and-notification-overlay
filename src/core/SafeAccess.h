#pragma once

#include <cstddef>
#include <cstdint>
#include <optional>

namespace QSO::Safe
{
    // The (id -> offset) table of the loaded Address Library, built once from REL::Offset2ID.
    //
    // Why this exists: REL::ID and REL::RelocationID call report_and_fail() when the running game's database has no
    // such id -- a message box, then the process ends. 1.5.97 numbers its database differently from the Anniversary
    // Edition, so an AE id is either missing (game ends) or, worse, present under a number that means something else.
    // These look the id up in the database the game actually loaded and say "not here" instead.
    std::optional<std::uintptr_t> Offset(std::uint64_t a_id);
    std::optional<std::uintptr_t> Address(std::uint64_t a_id);  // module base + offset
    std::size_t                   IdCount();                    // entries in the loaded database

    // True if a_count bytes at a_at are committed, readable memory (so peeking at a hook target cannot fault).
    bool Readable(std::uintptr_t a_at, std::size_t a_count);
}
