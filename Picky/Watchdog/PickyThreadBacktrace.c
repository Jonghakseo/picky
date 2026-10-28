//
//  PickyThreadBacktrace.c
//  Picky
//

#include "PickyThreadBacktrace.h"

#include <mach-o/loader.h>
#include <string.h>

/// Return addresses on Apple silicon may carry pointer-authentication bits;
/// user-space addresses fit in the low 36 bits.
static inline uintptr_t picky_strip_pointer(uintptr_t pointer) {
    return pointer & 0x0000000FFFFFFFFFULL;
}

/// Reads memory without faulting when a frame pointer is garbage.
static int picky_read_memory(uintptr_t address, void *destination, size_t length) {
    vm_size_t copied = 0;
    kern_return_t result = vm_read_overwrite(
        mach_task_self(),
        (vm_address_t)address,
        (vm_size_t)length,
        (vm_address_t)destination,
        &copied
    );
    return result == KERN_SUCCESS && copied == length;
}

int picky_thread_backtrace(thread_t thread, uintptr_t *frames, int max_frames) {
#if defined(__arm64__)
    if (frames == NULL || max_frames <= 0) {
        return 0;
    }
    if (thread_suspend(thread) != KERN_SUCCESS) {
        return -1;
    }

    int count = -1;
    arm_thread_state64_t state;
    mach_msg_type_number_t state_count = ARM_THREAD_STATE64_COUNT;
    if (thread_get_state(thread, ARM_THREAD_STATE64, (thread_state_t)&state, &state_count) == KERN_SUCCESS) {
        count = 0;
        frames[count++] = picky_strip_pointer((uintptr_t)arm_thread_state64_get_pc(state));

        // A leaf without its own frame (a syscall stub such as mach_msg2_trap)
        // keeps its caller only in lr; the first saved return address then
        // belongs to the caller's caller.
        uintptr_t link = picky_strip_pointer((uintptr_t)arm_thread_state64_get_lr(state));
        uintptr_t frame = (uintptr_t)arm_thread_state64_get_fp(state);
        uintptr_t first_saved = 0;
        uintptr_t pair[2];
        if (frame != 0 && picky_read_memory(frame, pair, sizeof(pair))) {
            first_saved = picky_strip_pointer(pair[1]);
        }
        if (link != 0 && link != first_saved && count < max_frames) {
            frames[count++] = link;
        }

        while (frame != 0 && count < max_frames) {
            if (!picky_read_memory(frame, pair, sizeof(pair))) {
                break;
            }
            uintptr_t return_address = picky_strip_pointer(pair[1]);
            if (return_address == 0) {
                break;
            }
            frames[count++] = return_address;
            // Stacks grow down, so each caller's frame sits above its callee's.
            if (pair[0] <= frame) {
                break;
            }
            frame = pair[0];
        }
    }

    thread_resume(thread);
    return count;
#else
    (void)thread;
    (void)frames;
    (void)max_frames;
    return -1;
#endif
}

int picky_image_uuid(const void *header, uint8_t uuid_out[16]) {
    if (header == NULL || uuid_out == NULL) {
        return 0;
    }
    const struct mach_header_64 *mach_header = (const struct mach_header_64 *)header;
    if (mach_header->magic != MH_MAGIC_64) {
        return 0;
    }
    const uint8_t *command = (const uint8_t *)(mach_header + 1);
    for (uint32_t index = 0; index < mach_header->ncmds; index++) {
        const struct load_command *load_command = (const struct load_command *)command;
        if (load_command->cmd == LC_UUID) {
            const struct uuid_command *uuid_command = (const struct uuid_command *)command;
            memcpy(uuid_out, uuid_command->uuid, 16);
            return 1;
        }
        command += load_command->cmdsize;
    }
    return 0;
}
