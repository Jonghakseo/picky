// The site's only Worker code: byte ranges for the films under /film/.
//
// Cloudflare serves static assets without ranges: a request with a `Range` header gets `200` and the
// whole file (https://developers.cloudflare.com/workers/static-assets/billing-and-limitations/).
// A browser can then reach a later point of a film only after downloading everything before it.
// Measured in iOS Safari at 300 KB/s: a jump to 0:40 of the 60 second film took 20 s, and 3.5 s
// once ranges were answered.
//
// `cloudflare.config.ts` routes only `/film/*.mp4` here (`runWorkerFirst`); every other request
// goes straight to the assets and never runs this code. Plain JavaScript on purpose: the build
// copies this file as the Worker bundle, with no bundler step
// (src/integrations/cloudflare-build-output.mjs).
//
// The assets hand a Worker a stream with no Content-Length, and a range answer has to state the
// file's size before its first byte. The build therefore writes `film-sizes.mjs` beside this file:
// each film's path and byte count, read from the same dist/ it uploads.
import sizes from "./film-sizes.mjs";

/** `bytes=a-b`, `bytes=a-`, or `bytes=-n` against a file of `size` bytes. `null`: not one plain range. */
export function parseRange(header, size) {
	const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
	if (!match || (match[1] === "" && match[2] === "")) return null;
	if (match[1] === "") {
		const length = Math.min(Number(match[2]), size);
		return length > 0 ? { start: size - length, end: size - 1 } : "unsatisfiable";
	}
	const start = Number(match[1]);
	const end = match[2] === "" ? size - 1 : Math.min(Number(match[2]), size - 1);
	if (start >= size || start > end) return "unsatisfiable";
	return { start, end };
}

/** Passes through `length` bytes after skipping `start`, then stops reading the file. */
function slice(start, length) {
	let skip = start;
	let left = length;
	return new TransformStream({
		transform(chunk, controller) {
			if (skip >= chunk.byteLength) {
				skip -= chunk.byteLength;
				return;
			}
			const piece = chunk.subarray(skip, Math.min(chunk.byteLength, skip + left));
			skip = 0;
			left -= piece.byteLength;
			controller.enqueue(piece);
			if (left === 0) controller.terminate();
		},
	});
}

export default {
	async fetch(request, env) {
		const range = request.headers.get("range");
		// The assets ignore Range, and treat a request that has one differently for caching headers.
		const headers = new Headers(request.headers);
		headers.delete("range");
		headers.delete("if-range");
		const response = await env.ASSETS.fetch(new Request(request, { headers }));

		const size = sizes[new URL(request.url).pathname];
		// Anything but the whole of a film this build knows (a 304, a 404, HEAD) goes back as the assets answered.
		if (response.status !== 200 || !response.body || !size || response.headers.has("content-encoding")) return response;

		const answer = new Headers(response.headers);
		answer.set("accept-ranges", "bytes");
		// If-Range names the version the browser holds part of. A different version gets the whole file.
		const ifRange = request.headers.get("if-range");
		const sameVersion = !ifRange || ifRange === response.headers.get("etag");
		const wanted = range && sameVersion ? parseRange(range, size) : null;

		if (wanted === "unsatisfiable") {
			await response.body.cancel();
			answer.set("content-range", `bytes */${size}`);
			return new Response(null, { status: 416, headers: answer });
		}
		// FixedLengthStream is what puts Content-Length on a streamed answer; a browser needs it to seek.
		if (wanted === null) return new Response(response.body.pipeThrough(new FixedLengthStream(size)), { status: 200, headers: answer });
		const length = wanted.end - wanted.start + 1;
		answer.set("content-range", `bytes ${wanted.start}-${wanted.end}/${size}`);
		const body = response.body.pipeThrough(slice(wanted.start, length)).pipeThrough(new FixedLengthStream(length));
		return new Response(body, { status: 206, headers: answer });
	},
};
