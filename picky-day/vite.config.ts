import { cloudflare } from "@cloudflare/vite-plugin";
import { defineConfig } from "vite";

export default defineConfig({
	plugins: [cloudflare()],
	build: {
		rollupOptions: {
			// 404.html is served for unknown paths (assets.notFoundHandling).
			input: { main: "index.html", notFound: "404.html" },
		},
	},
});
