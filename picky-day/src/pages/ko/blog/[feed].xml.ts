import { feedPaths, feedResponse } from "../../../blog-feed";

export const getStaticPaths = feedPaths;
export const GET = () => feedResponse("ko");
