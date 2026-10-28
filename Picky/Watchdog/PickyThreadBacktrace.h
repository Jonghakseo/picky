//
//  PickyThreadBacktrace.h
//  Picky
//
//  Reads another thread's call stack from inside the process. The watchdog's
//  stall sampler uses it to record what the main thread was doing while it
//  was stuck, at the moment it was stuck, instead of starting /usr/bin/sample
//  after the fact.
//

#ifndef PickyThreadBacktrace_h
#define PickyThreadBacktrace_h

#include <mach/mach.h>
#include <stdint.h>

/// Suspends `thread`, walks its frame-pointer chain into `frames` (the
/// program counter first, then return addresses, innermost first), and
/// resumes it. Nothing is allocated while the thread is suspended, so a
/// target holding the malloc lock cannot deadlock the caller.
///
/// Returns the number of frames written, or -1 when the thread could not be
/// suspended or read. Never call it with the calling thread.
int picky_thread_backtrace(thread_t thread, uintptr_t *frames, int max_frames);

/// Copies the LC_UUID of the Mach-O image whose header is at `header` into
/// `uuid_out`. Returns 1 on success, 0 when the image carries no UUID.
int picky_image_uuid(const void *header, uint8_t uuid_out[16]);

#endif /* PickyThreadBacktrace_h */
