/**
 * What a picked file needs before it goes up, loaded the first time one is attached: the photo shrinking
 * (`policy/upload-image.ts`) and the copy of a shrunk photo's "Original" toggle (`originalPhoto.*`,
 * web/phone/i18n/lazy/original-photo.json). Neither is needed to open the app, and the first load has little room left
 * (web/phone/build.mjs), so the chips import this with `import()` (attachments.tsx). A chip shows the toggle only after its photo
 * was shrunk, which is after this ran.
 */
import { addStrings } from "../../app/i18n";
import strings from "../../../i18n/lazy/original-photo.json";
import { browserImageCodec, prepareUploadImage, type PreparedUpload } from "../policy/upload-image";

addStrings(strings);

export function preparePhoto(file: File, name: string): Promise<PreparedUpload> {
  return prepareUploadImage(file, name, browserImageCodec());
}
