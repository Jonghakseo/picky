# Runbook: picky.day 콘텐츠 수정·배포·SEO 관리

공식 사이트 `https://picky.day`의 내용을 바꾸고 배포할 때 따르는 절차다. 사이트 구조, 생성 방식, 배포 설정의 정본은 [picky-day/README.md](../picky-day/README.md)이고, 이 런북은 작업 순서, 변경 유형별 처리 항목, SEO 유지 규칙을 다룬다.

## 1. 지금 갖춰진 것

| 영역 | 상태 | 위치 |
|---|---|---|
| 사이트 | Astro + Starlight 정적 사이트, en(`/`)·ko(`/ko/`) | `picky-day/` |
| 콘텐츠 원본 | 매뉴얼은 `docs/user-manual.md`, 가이드는 `Picky/Resources/hub-guides.json`과 `HubGuides/`에서 빌드 때 생성 | `src/integrations/picky-content.mjs` |
| 언어 | `/` 첫 방문만 한국어 브라우저를 `/ko/`로 보냄. 문서 페이지는 안내 배너만 띄움. 사용자가 고른 언어를 기억함 | `src/components/Landing.astro`, `src/language*.ts` |
| 미리보기 | Cloudflare 미리보기는 꺼 둠(`previews: false`). 켜면 `*.picky.day` 와일드카드가 `dl.picky.day`를 가로채 다운로드와 업데이트 피드가 404가 됨. 로컬 `astro preview`로 확인 | `cloudflare.config.ts` |
| 분석 | GTM `GTM-TKJ46NGF`에서 GA4 `G-SPEQCCSYWP`로 보냄. `picky.day` 호스트에서만 동작. 다운로드 클릭은 `download_click`과 `download_location`으로 기록 | `src/analytics.ts` |
| Search Console | 도메인 속성 `picky.day`. DNS TXT(`google-site-verification=...`)로 인증하고 GA4와 연결함 | Cloudflare DNS, Google 개인 계정 |
| 사이트맵 | `/sitemap-index.xml`. 번역 없는 `/ko/` 대체 페이지는 제외. robots.txt에 등록하고 Search Console에 제출함 | `astro.config.mjs`, `public/robots.txt` |
| 색인 제어 | 번역 없는 `/ko/` 페이지는 `noindex, follow`, hreflang 짝 제거. 404는 hreflang 없음 | `src/route-middleware.ts` |
| 메타데이터 | 페이지별 description, canonical, 언어별 `og:image`(1920×1200). 랜딩에는 `WebSite`·`SoftwareApplication` JSON-LD | frontmatter, `route-middleware.ts`, `Landing.astro` |
| 다운로드 집계 | Cloudflare의 `dl.picky.day` `*.dmg` 성공 응답(스크립트·봇·제외 IP 빼고)에 GitHub 릴리즈 dmg 고정 합계(2026-12-16 백업값)를 더함. 주 1회 자동 실행 | `pnpm run downloads`, `~/Documents/picky-metrics/` |
| 유입 경로 보존 | `/`→`/ko/` 리디렉션 전에 원래 referrer를 저장하고, `/ko/`에서 GA의 `page_referrer`로 넘김 | `Landing.astro`, `src/analytics.ts` |
| UTM 링크 | 외부에 공유하는 링크는 생성기로 만들고 기록함 | `pnpm run utm`, `~/Documents/picky-metrics/utm-links.csv` |
| GA4 보관 기간 | 이벤트·사용자 데이터 모두 14개월 | GA4 관리 > 데이터 수집 및 수정 > 데이터 보관 |
| 내부 트래픽 | `?picky_internal=1`로 한 번 연 브라우저는 GA를 아예 불러오지 않음 | `src/analytics.ts` |
| 자동 점검 | 깨진 링크, description 누락, 사이트맵·noindex 충돌, hreflang 오류를 잡음 | `pnpm check` (`scripts/check-site.mjs`) |

## 2. 기본 절차

어떤 변경이든 이 순서로 한다. 운영 배포는 사용자가 배포를 요청했을 때만 한다.

1. **수정**: 아래 3절에서 변경 유형에 맞는 파일을 고친다. 생성된 파일(`src/content/docs/docs/manual/`, `src/content/docs/{,ko/}guides/`, `public/guides-media/`)은 고치지 않는다. 다음 빌드에서 덮어쓰인다.
2. **빌드와 점검**:
   ```bash
   cd picky-day
   pnpm typecheck
   pnpm exec astro build
   pnpm check
   pnpm check:ranges   # Worker 코드, cloudflare.config.ts, 영상 파일, cf 버전을 바꿨을 때
   ```
   `pnpm check`가 실패하면 고치고 다시 돌린다. 경고를 무시하고 배포하지 않는다. `pnpm check:ranges`는 배포될 빌드 출력을 로컬 Workers 런타임에 올려 영상의 Range 응답을 파일과 대조한다.
3. **눈으로 확인**: `pnpm dev`로 바뀐 페이지를 en과 ko로 각각 연다. 화면이 바뀌었으면 라이트·다크 모드에서도 본다.
4. **미리보기**: `pnpm exec astro preview`로 빌드 결과를 로컬에서 띄워 확인한다. `cf previews deploy`는 쓰지 않는다(7절 참고).
5. **운영 배포**: `pnpm run deploy`. `run`을 빼면 같은 이름의 pnpm 내장 명령이 실행된다. 배포 직후 `pnpm run check:distribution`이 자동으로 돌아 업데이트 피드, 업데이트 zip, `Picky.dmg`, `latest.json`, 리다이렉트를 확인한다. 이 검사가 실패하면 설치된 앱이 업데이트를 못 받는 상태이므로 바로 되돌리거나 고친다. 이어서 `pnpm run check:ranges --live`가 운영 사이트의 영상이 Range 요청에 206으로 답하는지 확인한다. 이것만 실패하면 사이트와 업데이트는 정상이고 영상도 재생되지만, 영상에서 뒤로 건너뛰기가 느리다.
6. **배포 후 확인**: 5절의 명령으로 사이트 응답을 확인한다. Cloudflare 설정(`cf workers triggers deploy`, DNS, R2 도메인)만 바꿨을 때도 `pnpm run check:distribution`을 직접 돌린다.
7. **정리**: 커밋은 `.agents/skills/picky-commit/SKILL.md`를 따른다.

## 3. 변경 유형별 처리

### 3.1 사용자 매뉴얼 (`docs/user-manual.md`)

매뉴얼은 저장소의 문서이면서 사이트의 `/docs/manual/` 페이지다. 고치면 다음 배포 때 그대로 공개된다.

- `## N. 제목`이 페이지 하나가 된다. 장 순서와 번호 형식을 유지한다.
- **장 제목을 바꾸면 URL이 바뀐다**(`/docs/manual/<제목 slug>/`). 같은 커밋에서 `picky-day/public/_redirects`에 `옛경로 새경로 301`을 추가한다. 하위 제목(`###`)을 바꾸면 그 앵커로 걸린 외부 링크만 끊기므로 리디렉션은 필요 없다.
- 매뉴얼 안 링크는 `[...](#52-tasks-and-pickle-choices)`처럼 원래 단일 파일 기준 앵커로 쓴다. 생성기가 새 페이지 주소로 바꿔 준다. `docs/` 안의 다른 내부 문서 링크는 공개되지 않으므로 텍스트만 남는다.
- **각 장의 첫 문단이 검색 결과 설명(description)이 된다.** 장을 새로 쓰거나 첫 문단을 바꿀 때는 첫 문단을 그 장의 요약으로 쓴다. 표나 목록으로 시작하지 않는다.
- 공개 문서이므로 내부 계획, 미완성 기능, 개발자용 우회법, 내부 경로를 쓰지 않는다. 저장소 관리자용 메모는 `<!-- -->` 주석으로 남긴다(생성기가 지운다).
- 한국어 번역을 추가하려면 `picky-day/src/content/docs/ko/docs/manual/<slug>.md`에 손으로 쓴다. 이 파일은 영어 원문이 바뀌어도 자동으로 따라가지 않으므로, 영어 장을 고칠 때 한국어 파일도 함께 고친다. 번역이 생기면 `noindex`, 사이트맵 제외, hreflang 처리가 자동으로 풀린다.

### 3.2 가이드 (`Picky/Resources/hub-guides.json`)

가이드 제작과 검수는 [runbook/hub-guides.md](hub-guides.md)를 따른다. 사이트 쪽에서 추가로 볼 것은 다음과 같다.

- URL은 `/guides/<level>/<id>/`다. **`id`를 바꾸거나 레벨을 옮기면 URL이 바뀐다.** `_redirects`에 en과 ko 경로를 둘 다 추가한다.
- 가이드 `summary`가 그 페이지의 description이 된다. 한 문장으로, 무엇을 할 수 있는지 쓴다.
- 빌드가 GIF·PNG를 WebP로 바꿔 올리므로 사이트에 나가는 용량은 원본의 10~20% 정도다. 앱 번들에는 원본이 그대로 들어가니, 하나가 1.5MB를 넘지 않게 한다는 가이드 런북의 기준은 계속 지킨다.
- `kind: "update"` 항목은 사이트에 실리지 않는다. 사이트의 업데이트 내역은 3.3절로 따로 관리한다.

### 3.3 릴리즈 노트 (`src/content/docs/changelog/`)

정식(stable) 릴리즈를 배포한 뒤 사이트에도 올린다. beta는 올리지 않는다. 릴리즈 절차에서는 [runbook/release.md](release.md) 5.1절이 이 단계를 부른다.

1. `picky-day/src/content/docs/changelog/<version>.md`를 만든다. 형식은 README "Adding a release to the changelog"를 따른다(`slug: changelog/<version>`, `releaseDate`, `description`, `sidebar.hidden: true`, `###` 제목).
2. 내용은 릴리즈 노트 초안([runbook/release.md](release.md) 3절)의 Highlights와 Changes를 옮긴다. 옛 노트에서 옮길 때는 GitHub compare 링크, 빌드 메타데이터 블록, 내부 파이프라인 설명(릴리즈 스크립트, CI 게이트 등 사용자와 무관한 항목)은 뺀다.
3. 한국어 업데이트 페이지(`/ko/changelog/`)는 같은 목록을 자동으로 보여 주므로 따로 만들지 않는다. 개별 버전 페이지는 영어만 있고 `/ko/` 쪽은 `noindex`다.
4. 2절 절차대로 점검하고 배포한다.

### 3.4 직접 쓴 페이지 (다운로드, 시작하기, 개인정보 처리 안내)

- en과 ko 파일을 **항상 함께** 고친다. 한쪽만 고치면 두 언어가 서로 다른 사실을 말하게 된다.
- 앱 화면의 버튼·메뉴 이름은 `Picky/Resources/Localizable.xcstrings`의 실제 문자열과 같게 쓴다(예: Grant는 `허용하기`, Check for updates는 `업데이트 확인`). 문구 규칙은 [design/UX_WRITING.md](../design/UX_WRITING.md)를 따른다.
- frontmatter의 `description`을 빼먹지 않는다. 빠지면 `pnpm check`가 실패한다.

### 3.5 개인정보 처리 안내 (`privacy.md`, `ko/privacy.md`)

다음 중 하나라도 바뀌면 안내를 고친다. en·ko 둘 다 고치고 `lastUpdated` 날짜를 바꾼다.

- 사이트의 분석·추적: GTM 태그 추가, GA 설정(Google 신호, 광고 기능, 데이터 보관 기간), 새 쿠키, 새 외부 스크립트.
- 앱이 Picky 운영 주소로 보내는 네트워크 요청: 업데이트 확인, 피드백, 휴대폰 접속, 새로 생기는 요청.
- 호스팅·다운로드 제공 업체.
- 문의 경로.

GTM에 태그를 추가하는 일은 사이트 코드를 고치지 않아도 수집 범위를 바꾼다. GTM 게시 전에 이 안내부터 확인한다.

### 3.6 새 페이지 추가

1. `picky-day/src/content/docs/<경로>.md`(영어)와 `src/content/docs/ko/<경로>.md`(한국어)를 만든다. 한국어를 바로 못 쓰면 영어만 만들어도 된다. 그동안 `/ko/` 쪽은 영어 본문과 `noindex`로 나간다.
2. frontmatter에 `title`과 `description`을 쓴다.
3. 사이드바에 넣으려면 `astro.config.mjs`의 `sidebar`에 추가한다. 자동 생성 그룹(매뉴얼, 가이드 레벨) 안이면 따로 할 일이 없다.
4. 랜딩이나 다른 페이지에서 링크할 때는 en은 `/경로/`, ko는 `/ko/경로/`로 각각 건다.

### 3.6.1 블로그 글

형식, frontmatter, 글에 쓰는 컴포넌트와 이미지 처리는 README "Writing a blog post"를, 글쓴이 페르소나·문체·주장 범위·경쟁 제품 캡처 규칙은 `.agents/skills/picky-blog/SKILL.md`를 따른다.

1. en(`src/content/docs/blog/<slug>.mdx`)과 ko(`src/content/docs/ko/blog/<slug>.mdx`)를 함께 쓰고 `draft: true`로 둔다. `pnpm dev`에서만 보이고 운영 빌드에서는 빠진다.
2. 다른 제품에 관한 문장은 그 제품의 공식 문서나 직접 찍은 화면으로 확인하고, 문서는 글 끝 출처 목록에 남긴다. 확인한 날짜는 frontmatter `lastUpdated`와 캡처의 `capturedOn`에 쓰고 본문에는 쓰지 않는다. 비교 글의 관점과 금지 표현은 picky-blog 스킬을 따른다.
3. Picky에 관한 문장은 사용 설명서와 [UX Writing Guide](../design/UX_WRITING.md)가 허용하는 범위만 쓴다. 버튼·메뉴 이름은 `Localizable.xcstrings`와 맞춘다.
4. 사용자가 검토를 마치고 `촬영 필요` 자리를 모두 채우면 그 글의 en·ko 두 파일에서 `draft`를 지운다. 블로그는 2026-10-28에 공개됐으므로 `blog/index.mdx`는 건드리지 않는다. index를 다시 `draft`로 두면 `src/blog-status.mjs`가 운영 빌드에서 랜딩 메뉴와 사이드바의 블로그 링크를 숨긴다. 그다음 2절 절차대로 점검하고 배포한다.
5. 공개 배포 뒤 새 글 URL을 [리치 결과 테스트](https://search.google.com/test/rich-results)에 넣어 BlogPosting, BreadcrumbList, FAQPage가 오류 없이 읽히는지 본다. 그다음 Search Console URL 검사에서 색인 생성을 요청한다. RSS(`/blog/rss.xml`, `/ko/blog/rss.xml`)에 새 글이 들어갔는지도 본다.
6. 비교 글은 월 1회 정기 점검(6절) 때 출처를 다시 확인한다. 상대 제품 기능이 바뀌었으면 본문과 `lastUpdated`를 고친다.

### 3.7 페이지 이동·삭제

- **URL은 계약이다.** 출시된 앱, 외부 글, 검색 결과가 옛 주소를 들고 있다. 옮기거나 지울 때 같은 커밋에서 `public/_redirects`에 `옛경로 새경로 301`을 추가한다. 지운 페이지는 가장 가까운 상위 페이지로 보낸다.
- en과 ko 경로를 둘 다 적는다.
- 사이트맵은 다음 빌드에서 자동으로 갱신된다. Search Console에서 따로 삭제 요청을 하지 않는다.
- 앱이 여는 주소(재설치 링크, 공유 버튼, Hub에서 여는 문서 링크)를 바꾸려면 앱 코드에서 해당 URL을 `rg -n "picky.day" Picky`로 찾아 영향부터 확인한다.

### 3.8 랜딩 페이지 (`src/components/Landing.astro`)

- en과 ko 문구가 한 파일의 `copy` 객체에 같이 있다. 한쪽만 고치지 않는다. 제품 소개의 기준 문구와 약속 범위는 [UX Writing Guide](../design/UX_WRITING.md)를 따른다.
- 화면의 `headline`·`summary`와 검색·공유용 `title`·`description`은 따로 쓴다. 짧은 헤드라인으로 검색 설명까지 대체하지 않는다. 사이트 공통 영어 설명을 바꾸면 `astro.config.mjs`와 `scripts/check-site.mjs`의 기본 설명 검사값도 함께 맞춘다.
- 스크린샷은 `assets/screenshots/en/`과 `assets/screenshots/ko/`의 복사본이다(`public/images/`, `public/images/ko/`). 원본이 바뀌면 같이 복사한다. 페이지에는 빌드가 JPG 옆에 만드는 WebP가 나가고, JPG는 `og:image`용으로 남는다. WebP는 따로 만들거나 커밋하지 않는다. 이미지 안의 제목·설명도 바꿔야 한다면 `assets/screenshots/copy.json`을 수정하고 [스크린샷 갱신 절차](../assets/screenshots/README.md)를 따른다. 본문만 바꾼 뒤 이미지에 옛 포지셔닝을 남기지 않는다.
- 첫 화면의 배경 영상과 60초 영상은 `picky-day/public/film/`에 있고 `tools/launch-video/studio/web.sh`가 만든다. 영상을 다시 만들면 이 스크립트를 돌려 파일을 바꾸고 함께 커밋한다. 배경 루프의 사례 순서나 길이가 바뀌면 `src/landing-film.ts`의 `LENGTHS`와 `Landing.astro`의 `copy.film.scenes`도 같이 고친다. 어긋나면 첫 화면 아래 자막이 다른 장면을 가리킨다. 구성은 [picky-day/README.md](../picky-day/README.md)의 "The landing film"에 있다.
- 랜딩 하단의 기능 영상 구역(카드 네 장)은 `public/film/feature-<a|b|c|d>-<lang>.mp4`가 네 편 모두 있는 언어에만 나온다. 파일(영상, 카드 그림 WebP, 자막 VTT)은 `tools/launch-video/studio/web.sh features`가 마스터에서 만든다. 영상을 다시 만들면 그 스크립트를 돌려 파일을 바꾸고 함께 커밋하고, 배포 전에 `pnpm check:ranges`를 돌린다. 제목과 카드 아래 한 줄은 `Landing.astro`의 `copy.films`이고 en과 ko를 함께 고친다. 영상 속 동작이 출시된 앱과 같은지(영상이 릴리즈보다 앞서 가지 않는지) 배포 전에 확인한다. 구성은 [picky-day/README.md](../picky-day/README.md)의 "The feature films"에 있다.
- 대표 이미지(`01-hero.jpg`)는 페이지에는 더 나오지 않고 `og:image`로만 쓴다. 크기가 1920×1200에서 바뀌면 `Landing.astro`와 `src/route-middleware.ts`의 `og:image:width`/`height`도 고친다.
- Picky의 가격 정책이 사이트에 공개되면 `Landing.astro`의 JSON-LD `SoftwareApplication`에 `offers`를 추가한다. 공개 전에는 넣지 않는다.
- `<head>` 맨 앞의 리디렉션 스크립트는 `/`에서만 돈다. `/ko/`나 다른 페이지에 리디렉션을 추가하지 않는다. 검색 크롤러와 공유 링크가 꼬인다.

### 3.9 분석 이벤트 추가

1. 다운로드 링크는 `data-download="<위치>"` 속성만 붙이면 `download_click`에 위치가 기록된다. 새 위치 이름은 짧은 영문 소문자로 짓는다.
2. 새 이벤트가 필요하면 `src/analytics.ts`의 `track()`을 쓴다. GTM에 같은 이름의 맞춤 이벤트 트리거와 GA4 이벤트 태그를 만들고 게시한다. 보고서에서 나눠 볼 매개변수는 GA4 관리 > 맞춤 정의에 측정기준으로 등록한다.
3. 수집 범위가 바뀌면 3.5절대로 안내를 고친다.

### 3.10 다운로드 수 확인

퀘스트나 보고에 쓰는 다운로드 수는 GA의 `download_click`이 아니라 서버 집계를 정본으로 한다. GA는 광고 차단기를 쓰는 방문자와 dmg 직링크로 받은 사람을 놓친다.

1. `cd picky-day && pnpm run downloads`. 마지막 줄의 `Total downloads (quest count)`가 퀘스트 기준 숫자다.
2. 기록은 `~/Documents/picky-metrics/downloads-daily.csv`(일별 Cloudflare 집계)에 남는다. 이 폴더는 저장소 밖에 있으니 지우지 않는다. GitHub 릴리즈 dmg 수는 더 기록하지 않고, 스크립트의 고정 합계(2026-12-16 백업값)를 더한다. 예전 `downloads-github.csv`는 그날 이후 갱신되지 않는다.
3. Cloudflare 데이터는 약 30일만 남는다. 4주 넘게 실행하지 않으면 그 사이 기록이 사라진다. 주간 예약 작업(`picky-day-download-stats`)이 실행되는지 가끔 확인한다.
4. 본인 기기에서 받은 다운로드를 빼려면 그 기기의 공인 IP를 `config.json`의 `excludeIps`에 넣는다. 사무실 IP는 넣지 않는다. 같은 IP를 쓰는 동료 사용자까지 빠진다.
5. 테스트 중인 브라우저는 `https://picky.day/?picky_internal=1`을 한 번 열어 GA에서 뺀다. 새 브라우저나 시크릿 창에서는 다시 해야 한다.
6. 같은 사람이 여러 번 받은 것도 각각 센다. 사람 수에 가까운 값이 필요하면 `unique_ips` 열을 참고하되, 같은 사무실이나 같은 통신망을 쓰는 사람은 한 IP로 묶인다는 점을 감안한다.

### 3.11 UTM 링크 만들기

사이트 밖에 링크를 올릴 때는 항상 UTM을 붙인 picky.day 링크를 쓴다. 쇼츠·커뮤니티 퀘스트의 "활용"과 "체험자"는 이 링크로 들어온 방문과 다운로드 클릭으로 판단한다.

1. `cd picky-day && pnpm run utm -- --medium <매체> --source <플랫폼> --campaign <캠페인>`으로 만든다. 만든 링크는 `utm-links.csv`에 자동으로 기록된다. 메모는 `--note`로 남긴다.
2. 규칙:

   | 항목 | 값 |
   |---|---|
   | `--medium` | `shorts`(짧은 영상), `community`(커뮤니티·포럼 글), `social`(일반 SNS 글·프로필 링크), `chat`(개인·단톡 메시지), `email`, `referral`(다른 사이트에 건 링크) |
   | `--source` | 플랫폼 이름. 소문자와 하이픈만 쓴다(`youtube`, `instagram`, `tiktok`, `geeknews`, `okky`, `reddit`, `x`, `threads`, `kakaotalk`) |
   | `--campaign` | 쇼츠는 `shorts-01`처럼 영상 번호, 커뮤니티는 `community-2026-10-<글이름>`, 그 외는 짧은 출시·행사 이름 |
   | `--content` | 같은 캠페인 안에서 위치를 나눌 때만(`description`, `comment`, `bio-link`) |
   | `--lang ko` | 한국어 사용자 대상이면 붙인다. `/ko/`로 바로 연결돼 리디렉션을 거치지 않는다 |

3. `dl.picky.day/Picky.dmg` 직링크는 공유하지 않는다. 사이트를 거치지 않아 GA가 방문을 못 본다. 다운로드 수는 서버 집계에는 잡힌다.
4. 결과는 GA4 보고서 > 획득 > 트래픽 획득에서 측정기준을 "세션 캠페인"으로 바꿔 본다. 캠페인별 `download_click`은 탐색 분석에서 "세션 캠페인"과 이벤트 이름으로 본다.

## 4. SEO 유지 규칙

- **DNS TXT 레코드를 지우지 않는다.** Cloudflare `picky.day` 영역의 `google-site-verification=...` TXT(주석 "Google Search Console domain verification")가 Search Console 인증의 근거다. 지우면 인증이 풀리고 데이터 접근이 끊긴다.
- **번역 없는 `/ko/` 페이지는 색인하지 않는다.** 미들웨어와 사이트맵 필터가 자동으로 처리한다. 이 규칙을 끄면 같은 영어 본문이 두 주소로 색인돼 중복 콘텐츠가 된다.
- **미리보기는 색인하지 않는다.** `public/_headers`의 `https://:preview.picky.day/*` 규칙을 지우지 않는다.
- **페이지마다 고유한 title과 description을 둔다.** 같은 제목의 페이지가 둘 생기면 하나를 구체적으로 바꾼다.
- **robots.txt의 `Sitemap:` 줄을 유지한다.** Cloudflare가 운영 robots.txt 앞에 콘텐츠 신호 주석을 붙이는 것은 정상이다.
- **Starlight 기본 사이트맵을 다시 켜지 않는다.** `astro.config.mjs`에서 `@astrojs/sitemap`을 직접 설정해야 `/ko/` 대체 페이지를 거를 수 있다.

## 5. 배포 후 확인

```bash
for u in / /ko/ /docs/getting-started/ /ko/docs/getting-started/ /guides/ /changelog/ /privacy/ /sitemap-index.xml /robots.txt; do
  curl -s -o /dev/null -w "$u %{http_code}\n" https://picky.day$u
done
curl -s -o /dev/null -w "/nope %{http_code}\n" https://picky.day/nope               # 404
curl -sI https://picky.day/Picky.dmg | grep -i location                              # dl.picky.day
curl -sI https://picky.day/ | grep -ci x-robots                                     # 0 (운영에는 noindex 없음)
curl -s -A "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)" \
  -o /dev/null -w "googlebot %{http_code}\n" https://picky.day/sitemap-0.xml         # 200
```

URL을 옮겼다면 옛 주소가 301로 새 주소를 가리키는지 `curl -sI`로 확인한다.

새 페이지나 크게 바뀐 페이지를 빨리 반영하고 싶으면 Search Console의 URL 검사에서 해당 URL의 "색인 생성 요청"을 누른다. 사이트맵은 다시 제출하지 않아도 Google이 주기적으로 다시 읽는다.

## 6. 정기 점검 (월 1회 또는 큰 릴리즈 뒤)

| 어디서 | 무엇을 |
|---|---|
| Search Console > Sitemaps | `sitemap-index.xml` 상태가 "성공"이고 발견된 URL 수가 사이트맵 URL 수(`pnpm check` 출력의 `sitemap N`)와 비슷한지 |
| Search Console > 페이지 | "색인이 생성되지 않음" 사유. `/ko/` 대체 페이지가 `noindex`로 빠진 것은 정상, 그 외 사유는 조사 |
| Search Console > 실적 | 노출·클릭이 많은 검색어. 찾는 내용이 문서에 없으면 매뉴얼이나 가이드 보강 후보 |
| Search Console > 핵심 웹 지표 | 느린 URL. 대개 GIF가 많은 가이드 페이지 |
| GA4 | `page_view`, `download_click`(주요 이벤트), `download_location`별 비율 |
| Search Console > 개선사항 | 이동 경로, FAQ 등 구조화 데이터 오류. 블로그 글이 원인이면 frontmatter나 FAQ 형식을 고친다 |
| 블로그 비교 글 | 출처 링크가 살아 있는지, 상대 제품 기능이 글과 같은지. 바뀌었으면 본문과 `lastUpdated` 수정 |

## 7. 알려진 함정

- **오래된 Build Output 업로드**: `cf build`는 `astro build`를 실행만 하고 Cloudflare Build Output을 만들지 않는다. `src/integrations/cloudflare-build-output.mjs`가 `dist/`에서 만들어 준다. 이 통합을 빼거나 순서를 바꾸면 `cf deploy`가 예전 `.cloudflare/output`을 그대로 올린다. 의심되면 `.cloudflare/output/v0/workers/default/assets/index.html`이 방금 빌드와 같은지 본다.
- **Worker 코드는 영상 Range 하나뿐**: `/film/*.mp4` 요청만 `src/worker/film-ranges.mjs`를 거친다(`cloudflare.config.ts`의 `runWorkerFirst`). Cloudflare 정적 자산이 Range 요청에 파일 전체를 돌려주기 때문에 둔 것이다. 패턴을 넓히면 맞는 요청마다 Worker가 실행되니 넓히지 않는다. 영상 파일을 추가하면 빌드가 크기 표(`film-sizes.mjs`)를 다시 만든다.
- **도메인 설정 반영 시점**: `cloudflare.config.ts`의 `domains`는 `cf deploy`나 `cf workers triggers deploy`로만 반영된다.
- **미리보기를 켜지 않는다**: `previews: true`이면 Worker가 `*.picky.day` 와일드카드를 차지해 `dl.picky.day`(R2)까지 가로챈다. 2026-10-17에 이 때문에 Sparkle 피드, `Picky.dmg`, 업데이트 zip이 모두 404를 냈다. 다시 켜야 하면 `dl.picky.day`와 겹치지 않는 별도 호스트로 옮기고, 배포 뒤 `curl -sI https://dl.picky.day/appcast.xml`이 `200`인지 확인한다.
- **분석 테스트**: 분석은 `picky.day`에서만 돈다. 로컬에서는 GA에 아무것도 가지 않는 것이 정상이다. 운영에서 확인할 때는 GA4 DebugView나 GTM 미리보기를 쓴다.
- **빌드 경고**: `The collection "i18n" does not exist or is empty`는 UI 번역 덮어쓰기를 쓰지 않아서 나오는 경고이고 무시해도 된다.
