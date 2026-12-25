/** One image file, decoded away from the Host's own thread (image-library.ts). It answers once and ends. */
import { parentPort, workerData } from "node:worker_threads";
import { drawnRaster, drawnSvg, ImageProblem } from "./raster.js";

export interface ImageJob {
  bytes: Uint8Array;
  isVector: boolean;
}
export type ImageJobAnswer = { png: Uint8Array } | { problem: string };

const { bytes, isVector } = workerData as ImageJob;
let answer: ImageJobAnswer;
try {
  const data = Buffer.from(bytes);
  answer = { png: isVector ? await drawnSvg(data) : drawnRaster(data) };
} catch (error) {
  if (!(error instanceof ImageProblem)) throw error;
  answer = { problem: error.message };
}
parentPort!.postMessage(answer);
