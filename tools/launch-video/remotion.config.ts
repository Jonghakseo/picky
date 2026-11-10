import { Config } from "@remotion/cli/config";

// PNG frames keep UI text sharp before the final encode; JPEG frames smear it.
Config.setVideoImageFormat("png");
Config.setOverwriteOutput(true);
Config.setConcurrency(6);
