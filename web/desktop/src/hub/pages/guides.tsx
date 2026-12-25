import "@ui/hub/guides/guides.css";
import { GuidesPage } from "@ui/hub/guides/GuidesPage";
import type { HubPageModule } from "../host";
import { guideMediaUrl, guides } from "../shared/guides";

export const page: HubPageModule = (host) => ({
  component: (props) => {
    const list = host.shared(guides).value;
    return list ? <GuidesPage {...props} guides={list} mediaUrl={guideMediaUrl} /> : null;
  },
});
