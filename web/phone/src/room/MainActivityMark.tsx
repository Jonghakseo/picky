/**
 * The mark in front of the main room's activity line (`policy/main-activity.ts`). Brand marks are the Mac's asset
 * catalog SVGs (Picky/Assets.xcassets/*-logo.imageset); Chrome, Xcode, and the Google Docs, Sheets, and Drive marks,
 * which the Mac draws from installed app icons or PNGs, are simplified tracings. Part of the lazy `MainActivityRow.tsx`
 * chunk, so the first load keeps its budget (web/phone/build.mjs).
 */
import type { JSX } from "preact";

import type { MainActivityMark } from "@ui/room/policy/main-activity";
import { DocText, Globe, MagnifyingGlass, Pencil } from "./tool-icons";

const SIZE = 14;

function svg(mark: string, viewBox: string, children: JSX.Element | JSX.Element[], template = false): JSX.Element {
  return (
    <svg
      width={SIZE}
      height={SIZE}
      viewBox={viewBox}
      aria-hidden="true"
      focusable="false"
      class={`main-activity-mark${template ? " main-activity-mark--template" : ""}`}
      {...({ "data-mark": mark } as Record<string, string>)}
    >
      {children}
    </svg>
  );
}

export function MainActivityMarkIcon({ mark }: { mark: MainActivityMark }): JSX.Element {
  switch (mark) {
    case "chrome":
      return svg("chrome", "0 0 48 48", [
        <path key="r" fill="#EA4335" d="M24 24 4.95 13A22 22 0 0 1 43.05 13z" />,
        <path key="y" fill="#FBBC04" d="M24 24 43.05 13A22 22 0 0 1 24 46z" />,
        <path key="g" fill="#34A853" d="M24 24 24 46A22 22 0 0 1 4.95 13z" />,
        <circle key="w" cx="24" cy="24" r="10" fill="#fff" />,
        <circle key="b" cx="24" cy="24" r="8" fill="#4285F4" />,
      ]);
    case "xcode":
      return svg("xcode", "0 0 48 48", [
        <rect key="bg" x="2" y="2" width="44" height="44" rx="10" fill="#147EFB" />,
        <g key="hammer" transform="rotate(-45 24 24)" fill="#fff">
          <rect x="22" y="17" width="4" height="22" rx="1.5" />
          <rect x="14" y="10" width="20" height="8" rx="2" />
        </g>,
      ]);
    case "github":
      return svg(
        "github",
        "0 0 24 24",
        <path
          fill="currentColor"
          d="M12 .297c-6.63 0-12 5.373-12 12 0 5.303 3.438 9.8 8.205 11.387.6.113.82-.258.82-.577 0-.285-.01-1.04-.015-2.04-3.338.724-4.042-1.61-4.042-1.61-.546-1.387-1.333-1.756-1.333-1.756-1.09-.744.083-.729.083-.729 1.205.084 1.84 1.237 1.84 1.237 1.07 1.835 2.807 1.305 3.492.998.108-.775.418-1.305.762-1.605-2.665-.3-5.466-1.332-5.466-5.93 0-1.31.465-2.38 1.235-3.22-.135-.303-.535-1.523.117-3.176 0 0 1.008-.322 3.3 1.23.957-.266 1.983-.399 3.003-.404 1.02.005 2.047.138 3.006.404 2.29-1.552 3.296-1.23 3.296-1.23.653 1.653.243 2.873.12 3.176.77.84 1.233 1.91 1.233 3.22 0 4.61-2.805 5.625-5.475 5.92.42.36.81 1.096.81 2.22 0 1.606-.015 2.896-.015 3.286 0 .315.21.69.825.57C20.565 22.092 24 17.592 24 12.297c0-6.627-5.373-12-12-12"
        />,
        true,
      );
    case "google":
      return svg("google", "0 0 24 24", [
        <path key="b" fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" />,
        <path key="g" fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" />,
        <path key="y" fill="#FBBC05" d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" />,
        <path key="r" fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" />,
      ]);
    case "gmail":
      return svg("gmail", "52 42 88 66", [
        <path key="1" fill="#4285f4" d="M58 108h14V74L52 59v43c0 3.32 2.69 6 6 6" />,
        <path key="2" fill="#34a853" d="M120 108h14c3.32 0 6-2.69 6-6V59l-20 15" />,
        <path key="3" fill="#fbbc04" d="M120 48v26l20-15v-8c0-7.42-8.47-11.65-14.4-7.2" />,
        <path key="4" fill="#ea4335" d="M72 74V48l24 18 24-18v26L96 92" />,
        <path key="5" fill="#c5221f" d="M52 51v8l20 15V48l-5.6-4.2c-5.94-4.45-14.4-.22-14.4 7.2" />,
      ]);
    case "googleDocs":
      return svg("googleDocs", "0 0 24 24", [
        <path key="p" fill="#4285F4" d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />,
        <path key="f" fill="#A1C2FA" d="M14 2v6h6z" />,
        <path key="l" fill="#fff" d="M8 12h8v1.5H8zm0 3h8v1.5H8zm0 3h5v1.5H8z" />,
      ]);
    case "googleSheets":
      return svg("googleSheets", "0 0 24 24", [
        <path key="p" fill="#0F9D58" d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />,
        <path key="f" fill="#87CEAC" d="M14 2v6h6z" />,
        <path key="c" fill="#fff" d="M8 11h8v7H8z" />,
        <path key="g" fill="#0F9D58" d="M11.5 11h1v7h-1zM8 14h8v1H8z" />,
      ]);
    case "googleDrive":
      return svg("googleDrive", "0 0 24 24", [
        <path key="y" fill="#FFBA00" d="M8.6 3h6.8l7.1 12.3h-6.8z" />,
        <path key="g" fill="#00AC47" d="M8.6 3 1.5 15.3l3.4 5.9L12 9z" />,
        <path key="b" fill="#2684FC" d="M4.9 21.2h14.2l3.4-5.9H8.3z" />,
      ]);
    case "notion":
      return svg("notion", "0 0 100 100", [
        <path
          key="bg"
          fill="#fff"
          d="M6.017 4.313l55.333 -4.087c6.797 -0.583 8.543 -0.19 12.817 2.917l17.663 12.443c2.913 2.14 3.883 2.723 3.883 5.053v68.243c0 4.277 -1.553 6.807 -6.99 7.193L24.467 99.967c-4.08 0.193 -6.023 -0.39 -8.16 -3.113L3.3 79.94c-2.333 -3.113 -3.3 -5.443 -3.3 -8.167V11.113c0 -3.497 1.553 -6.413 6.017 -6.8z"
        />,
        <path
          key="n"
          fill="#000"
          fill-rule="evenodd"
          clip-rule="evenodd"
          d="M61.35 0.227l-55.333 4.087C1.553 4.7 0 7.617 0 11.113v60.66c0 2.723 0.967 5.053 3.3 8.167l13.007 16.913c2.137 2.723 4.08 3.307 8.16 3.113l64.257 -3.89c5.433 -0.387 6.99 -2.917 6.99 -7.193V20.64c0 -2.21 -0.873 -2.847 -3.443 -4.733L74.167 3.143c-4.273 -3.107 -6.02 -3.5 -12.817 -2.917zM25.92 19.523c-5.247 0.353 -6.437 0.433 -9.417 -1.99L8.927 11.507c-0.77 -0.78 -0.383 -1.753 1.557 -1.947l53.193 -3.887c4.467 -0.39 6.793 1.167 8.54 2.527l9.123 6.61c0.39 0.197 1.36 1.36 0.193 1.36l-54.933 3.307 -0.68 0.047zM19.803 88.3V30.367c0 -2.53 0.777 -3.697 3.103 -3.893L86 22.78c2.14 -0.193 3.107 1.167 3.107 3.693v57.547c0 2.53 -0.39 4.67 -3.883 4.863l-60.377 3.5c-3.493 0.193 -5.043 -0.97 -5.043 -4.083zm59.6 -54.827c0.387 1.75 0 3.5 -1.75 3.7l-2.91 0.577v42.773c-2.527 1.36 -4.853 2.137 -6.797 2.137 -3.107 0 -3.883 -0.973 -6.21 -3.887l-19.03 -29.94v28.967l6.02 1.363s0 3.5 -4.857 3.5l-13.39 0.777c-0.39 -0.78 0 -2.723 1.357 -3.11l3.497 -0.97v-38.3L30.48 40.667c-0.39 -1.75 0.58 -4.277 3.3 -4.473l14.367 -0.967 19.8 30.327v-26.83l-5.047 -0.58c-0.39 -2.143 1.163 -3.7 3.103 -3.89l13.4 -0.78z"
        />,
      ]);
    case "slack":
      return svg("slack", "0 0 24 24", [
        <rect key="1" x="10" y="1.5" width="4" height="9" rx="2" fill="#36C5F0" />,
        <rect key="2" x="10" y="13.5" width="4" height="9" rx="2" fill="#2EB67D" />,
        <rect key="3" x="13.5" y="10" width="9" height="4" rx="2" fill="#ECB22E" />,
        <rect key="4" x="1.5" y="10" width="9" height="4" rx="2" fill="#E01E5A" />,
        <rect key="5" x="5" y="5" width="4" height="4" rx="2" fill="#E01E5A" />,
        <rect key="6" x="15" y="5" width="4" height="4" rx="2" fill="#ECB22E" />,
        <rect key="7" x="15" y="15" width="4" height="4" rx="2" fill="#2EB67D" />,
        <rect key="8" x="5" y="15" width="4" height="4" rx="2" fill="#36C5F0" />,
      ]);
    case "jira":
      return svg("jira", "0 0 24 24", [
        <path key="bg" fill="#1868db" d="M0 6a6 6 0 0 1 6-6h12a6 6 0 0 1 6 6v12a6 6 0 0 1-6 6H6a6 6 0 0 1-6-6z" />,
        <path
          key="j"
          fill="#fff"
          d="M9.051 15.434H7.734c-1.988 0-3.413-1.218-3.413-3h7.085c.367 0 .605.26.605.63v7.13c-1.772 0-2.96-1.435-2.96-3.434zm3.5-3.543h-1.318c-1.987 0-3.413-1.196-3.413-2.978h7.085c.367 0 .627.239.627.608v7.13c-1.772 0-2.981-1.435-2.981-3.434zm3.52-3.522h-1.317c-1.987 0-3.413-1.217-3.413-3h7.085c.367 0 .605.262.605.61v7.129c-1.771 0-2.96-1.435-2.96-3.434z"
        />,
      ]);
    case "figma":
      return svg("figma", "0 0 64 64", [
        <path key="1" fill="#24CB71" d="M12 52c0-5.523 4.477-10 10-10h10v10c0 5.523-4.477 10-10 10s-10-4.477-10-10z" />,
        <path key="2" fill="#FF7237" d="M32 2v20h10c5.523 0 10-4.477 10-10S47.523 2 42 2z" />,
        <circle key="3" cx="41.92" cy="32" r="10" fill="#00B6FF" />,
        <path key="4" fill="#FF3737" d="M12 12c0 5.523 4.477 10 10 10h10V2H22C16.477 2 12 6.477 12 12z" />,
        <path key="5" fill="#874FFF" d="M12 32c0 5.523 4.477 10 10 10h10V22H22c-5.523 0-10 4.477-10 10z" />,
      ]);
    case "sentry":
      return svg(
        "sentry",
        "0 0 50 44",
        <path
          fill="currentColor"
          d="M29,2.26a4.67,4.67,0,0,0-8,0L14.42,13.53A32.21,32.21,0,0,1,32.17,40.19H27.55A27.68,27.68,0,0,0,12.09,17.47L6,28a15.92,15.92,0,0,1,9.23,12.17H4.62A.76.76,0,0,1,4,39.06l2.94-5a10.74,10.74,0,0,0-3.36-1.9l-2.91,5a4.54,4.54,0,0,0,1.69,6.24A4.66,4.66,0,0,0,4.62,44H19.15a19.4,19.4,0,0,0-8-17.31l2.31-4A23.87,23.87,0,0,1,23.76,44H36.07a35.88,35.88,0,0,0-16.41-31.8l4.67-8a.77.77,0,0,1,1.05-.27c.53.29,20.29,34.77,20.66,35.17a.76.76,0,0,1-.68,1.13H40.6q.09,1.91,0,3.81h4.78A4.59,4.59,0,0,0,50,39.43a4.49,4.49,0,0,0-.62-2.28Z"
        />,
        true,
      );
    case "brain":
      return svg(
        "brain",
        "0 0 16 16",
        <path
          fill="none"
          stroke="currentColor"
          stroke-width={1.2}
          stroke-linejoin="round"
          d="M8 3.2a2.3 2.3 0 0 0-4.3.9 2.4 2.4 0 0 0-1.3 3.8 2.4 2.4 0 0 0 1.4 3.9A2.3 2.3 0 0 0 8 12.6zM8 3.2a2.3 2.3 0 0 1 4.3.9 2.4 2.4 0 0 1 1.3 3.8 2.4 2.4 0 0 1-1.4 3.9A2.3 2.3 0 0 1 8 12.6z"
        />,
        true,
      );
    case "docText":
      return <DocText size={SIZE} class="main-activity-mark main-activity-mark--template" />;
    case "pencil":
      return <Pencil size={SIZE} class="main-activity-mark main-activity-mark--template" />;
    case "globe":
      return <Globe size={SIZE} class="main-activity-mark main-activity-mark--template" />;
    case "magnifyingGlass":
      return <MagnifyingGlass size={SIZE} class="main-activity-mark main-activity-mark--template" />;
  }
}
