# picky-backend

Picky 계정 신원 확인용 백엔드입니다. Cloudflare Workers에서 [Better Auth](https://better-auth.com/docs/authentication/google)로 Google 로그인을 처리하고, 사용자와 세션은 Cloudflare D1에 저장합니다. 운영 주소는 `https://api.picky.day`, 로컬 개발 주소는 `http://localhost:8787`입니다.

> **이 로그인은 "누구인지"만 알려 줍니다.** Google 계정으로 신원을 확인할 뿐이고, 사용자의 Mac을 제어할 권한이 아닙니다. Mac 앱, 로컬 `picky-agentd`, 원격 PWA 게이트웨이의 페어링과 권한은 이 백엔드의 세션과 별개이며, 이 세션으로 대신할 수 없습니다.

이 디렉터리는 Picky 앱, `agentd`, PWA와 코드를 공유하지 않는 독립 pnpm 루트입니다 (`pnpm-workspace.yaml`). 의존성과 lockfile이 저장소 루트 workspace에 섞이지 않습니다. 현재 범위는 health, Google 로그인, 현재 사용자 조회까지입니다. Picky 앱과 PWA의 로그인 연결, 이메일/비밀번호 로그인, 설정 백업, 유료 AI는 아직 없습니다.

## 준비된 외부 설정

| 용도 | Google 프로젝트 표시 이름 / ID | OAuth 웹 클라이언트 | 승인된 리디렉션 URI |
| --- | --- | --- | --- |
| 개발 | `Picky Development` / `matjeom` | `Picky Backend Development` | `http://localhost:8787/api/auth/callback/google` |
| 운영 | `Picky` / `czcz-init` | `Picky Backend Production` | `https://api.picky.day/api/auth/callback/google` |

두 프로젝트의 OAuth 앱 이름도 각각 `Picky Development`, `Picky`입니다. Google 프로젝트 ID는 [생성 후 바꿀 수 없으므로](https://docs.cloud.google.com/resource-manager/docs/creating-managing-projects) 기존 값을 유지합니다. Firebase Auth는 사용하지 않습니다.

두 앱 모두 External / Testing 상태이며 소유자 계정을 테스트 사용자로 등록했습니다. 권한은 `openid`, `userinfo.email`, `userinfo.profile`만 등록했습니다. 홈페이지와 개인정보처리방침 주소는 `https://picky.day/`, `https://picky.day/privacy/`, 승인 도메인은 `picky.day`입니다. 브랜드 검증은 제출하지 않았습니다. 운영 프로젝트의 기존 `czcz-WC` 클라이언트와 이전 승인 도메인은 삭제하지 않았고, 새 Picky 클라이언트는 별도 자격 증명을 사용합니다.

Cloudflare D1 `picky-backend-auth`에 `0001_init.sql`을 적용했습니다. ID는 `wrangler.jsonc`에 기록했습니다. **Worker와 `api.picky.day`는 아직 배포하지 않았습니다.** Mac 앱과 PWA도 변경하지 않았습니다.

현재 개발 머신에만 있는 파일은 다음과 같습니다. 모두 Git에서 제외하며 파일 권한은 `0600`, `.secrets/` 디렉터리는 `0700`입니다.

- `.dev.vars`: 실제 개발용 Google 자격 증명과 무작위 Better Auth 시크릿
- `.secrets/google-development.json`, `.secrets/google-production.json`: 환경별 Google 웹 클라이언트 자격 증명
- `.secrets/worker-production.json`: 향후 Worker에 등록할 운영 시크릿. 개발 환경과 다른 Better Auth 시크릿을 사용합니다.

시크릿 파일은 이 머신 밖에 백업하지 않았습니다. 필요한 경우 비밀번호 관리자에 별도로 보관하고, 채팅·이슈·커밋에 붙이지 마세요.

## 엔드포인트

| 메서드와 경로 | 동작 |
| --- | --- |
| `GET /health` | 설정과 D1이 모두 정상이면 200, 아니면 503. 값은 노출하지 않고 상태만 알려 줍니다. |
| `POST /api/auth/sign-in/social` | 본문 `{"provider":"google","callbackURL":"..."}`. Google 동의 화면 주소를 `{url, redirect}`로 돌려줍니다. |
| `GET /api/auth/callback/google` | Google이 브라우저를 돌려보내는 곳. 검증 후 세션 쿠키를 심고 `callbackURL`로 이동합니다. |
| `GET /api/auth/get-session` | Better Auth 형식의 세션 조회. 세션이 없으면 `null`. |
| `POST /api/auth/sign-out` | 세션을 서버에서 삭제하고 쿠키를 지웁니다. |
| `GET /api/me` | 로그인한 사용자 `{user: {id, name, email, image}, session: {expiresAt}}`. 세션이 없으면 401. |

`/api/auth/*`는 위 표의 경로와 Better Auth의 `/api/auth/ok`, `/api/auth/error`만 열려 있습니다. 계정 연결, 사용자 수정, 토큰 조회, 세션 목록 같은 Better Auth 기본 엔드포인트와 이메일/비밀번호 경로는 모두 404입니다. `sign-in/social`의 직접 `idToken` 제출은 404(`ID_TOKEN_NOT_SUPPORTED`), `scopes`·`additionalParams`를 통한 권한 변경은 400(`IDENTITY_ONLY_SIGN_IN`)으로 거부합니다. 공개 `/migrate` 엔드포인트는 없습니다. 마이그레이션은 아래 명령으로만 적용합니다.

## 설정

값은 `wrangler.jsonc`의 `vars`(운영 기본값) 또는 로컬 `.dev.vars`에서 읽고, 시크릿은 코드에 기본값이 없습니다. 하나라도 빠지거나 형식이 틀리면 `/api/*`는 전부 503(`backend_not_configured`)으로 닫히고 `/health`도 503을 돌려줍니다. 로그에는 설정 이름만 남고 값은 남지 않습니다.

| 이름 | 종류 | 설명 |
| --- | --- | --- |
| `BETTER_AUTH_URL` | var | API의 공개 origin. `https://api.picky.day`. 경로를 붙이지 않습니다. `http`는 `localhost`에서만 허용합니다. |
| `ALLOWED_ORIGINS` | var | 자격 증명 포함 호출을 허용할 브라우저 origin을 쉼표로 나열합니다. 와일드카드, 경로, `localhost` 밖의 `http`는 설정 오류입니다. 비워 두면 API 자기 origin만 허용합니다. |
| `BETTER_AUTH_SECRET` | secret | 32자 이상의 무작위 문자열. `openssl rand -base64 32`로 만듭니다. |
| `GOOGLE_CLIENT_ID` | secret | Google "웹 애플리케이션" OAuth 클라이언트 ID. |
| `GOOGLE_CLIENT_SECRET` | secret | 같은 클라이언트의 시크릿. |

`wrangler.jsonc`는 `account_id`, 준비된 D1 `database_id`, 향후 사용할 `api.picky.day` 커스텀 도메인을 담고 있습니다. `workers_dev`와 미리보기 URL은 꺼 두었습니다. 로컬 개발은 같은 바인딩 이름의 로컬 D1을 사용하며 원격 D1에 요청하지 않습니다.

### Google OAuth 클라이언트

위 표의 "웹 애플리케이션" 클라이언트 두 개를 만들었습니다. 개발·운영 콜백을 한 클라이언트에 섞지 않습니다. 서버 코드 흐름은 [Google 웹 서버 OAuth 문서](https://developers.google.com/identity/protocols/oauth2/web-server)를 따릅니다.

- 요청 범위는 `openid`, `email`, `profile`만 사용합니다. 민감·제한 범위는 요청하지 않습니다.
- JavaScript origin도 각각 `http://localhost:8787`, `https://api.picky.day` 하나씩 등록했습니다. 이 서버 코드 흐름은 Google One Tap을 사용하지 않습니다.
- 새로 내려받은 클라이언트 JSON은 `.secrets/` 등 Git에서 제외한 위치에만 보관하세요.

## 로컬에서 실행

```bash
pnpm install
# 새 체크아웃에서만 실행합니다. 이미 준비된 .dev.vars를 덮어쓰지 마세요.
cp -n .dev.vars.example .dev.vars
# 파일이 새로 생겼다면 값을 채우고 chmod 600 .dev.vars를 실행합니다.
pnpm run db:migrate:local        # .wrangler/state 아래 로컬 D1에 migrations/ 적용
pnpm run dev                     # http://localhost:8787
```

앱의 요청과 D1 실행은 로컬에서 처리합니다. 로컬 D1은 `.wrangler/state`에 있고 `pnpm run db:reset:local`로 지웁니다. `wrangler.jsonc`의 `dev.host=localhost:8787`와 `upstream_protocol=http`는 그대로 유지하세요. 이 설정이 없으면 Wrangler가 운영 route를 보고 브라우저의 `Origin`을 바꿔, 정상 로컬 로그인도 403으로 차단됩니다. 브라우저에서는 Google에 등록한 `http://localhost:8787` 주소를 사용하세요.

## 스크립트

| 명령 | 설명 |
| --- | --- |
| `pnpm run dev` | `wrangler dev`로 8787 포트에서 실행 |
| `pnpm run typecheck` | `tsc --noEmit` |
| `pnpm test` | 실제 Worker 핸들러와 로컬 D1로 Vitest 실행 |
| `pnpm run build` | `wrangler deploy --dry-run --outdir dist`. 번들만 만들고 배포하지 않습니다. |
| `pnpm run db:migrate:local` | `migrations/`를 로컬 D1에 적용 |
| `pnpm run db:reset:local` | 로컬 D1 파일 삭제 |
| `pnpm run db:generate -- <name>` | 스키마가 바뀌었을 때 다음 마이그레이션 SQL 생성 |
| `pnpm run db:check` | 마이그레이션이 빠졌으면 종료 코드 1 |

## 스키마 갱신 절차

테이블 구조는 `src/auth-options.ts`의 Better Auth 옵션(플러그인, 추가 필드, rate limit 저장소)이 결정합니다. 옵션이나 `better-auth` 버전을 바꾼 뒤에는 이렇게 합니다.

1. `pnpm run db:check`로 마이그레이션이 모자라는지 봅니다. `pnpm test`의 `schema.test.ts`도 같은 사실을 D1에서 확인합니다.
2. 모자라면 `pnpm run db:generate -- add_something`을 실행합니다. 커밋된 `migrations/*.sql`을 메모리 SQLite에 재생한 뒤, Better Auth가 더 필요하다고 한 차이만 다음 번호 파일로 씁니다.
3. 생성된 SQL을 읽어 보고 커밋합니다. 이미 적용된 마이그레이션 파일은 고치지 않습니다.
4. `pnpm run db:migrate:local`로 적용합니다.

`migrations/0001_init.sql`은 이 절차로 만든 첫 파일입니다. 원본 설명은 [Better Auth 데이터베이스 문서](https://better-auth.com/docs/concepts/database), D1 적용 방식은 [D1 마이그레이션 문서](https://developers.cloudflare.com/d1/reference/migrations/)를 보세요.

## 테스트

`test/`의 테스트는 `@cloudflare/vitest-pool-workers`가 띄운 workerd 안에서 실제 `fetch` 핸들러, Better Auth, 로컬 D1 마이그레이션을 그대로 실행합니다. 가짜는 Google HTTP 하나뿐이고(`test/support/fake-google.ts`), 토큰 엔드포인트에서 클라이언트 시크릿, 리디렉션 URI, 일회용 코드, PKCE 검증값을 Google처럼 확인합니다. 그 외 외부 요청이 나가면 테스트가 실패합니다. 참고: [Workers Vitest 통합](https://developers.cloudflare.com/workers/testing/vitest-integration/).

검증하는 공개 계약은 다음과 같습니다.

- 로그인 시작: 정확한 `redirect_uri`, S256 PKCE, 시도마다 다른 `state`, 신원 범위만 요청, HttpOnly 상태 쿠키
- 콜백 전체: 코드 교환, 세션 쿠키 속성, `callbackURL`로 이동, `/api/me` 조회, 같은 사용자 재로그인
- 변조 방어: 모르는 `state`, 상태 쿠키 없는 콜백(로그인 CSRF), 재사용된 콜백, 사용자 거부, 코드 교환 실패, 콜백에서 이동 대상 바꾸기 시도
- 오픈 리디렉션: 외부, 프로토콜 상대, 역슬래시, 다른 포트, 비슷한 호스트의 `callbackURL`, `errorCallbackURL`, `newUserCallbackURL`
- origin 정책: 허용 origin의 자격 증명 포함 CORS와 preflight, 금지 origin과 `null`, `Origin` 없는 쓰기 요청 차단
- 세션: 없음, 위조, 만료, 로그아웃 후 서버 측 삭제, https 배포의 `Secure`와 `__Secure-` 쿠키
- 저장 최소화: Google이 토큰을 줘도 D1에 access, refresh, ID 토큰이 남지 않음
- rate limit: 주소별 분당 10회 제한과 D1 카운터, 클라이언트 주소가 없으면 거부
- 닫힌 설정: 시크릿, URL, origin 목록이 빠지거나 틀리면 503
- 코드 흐름 한정: 직접 ID 토큰 제출, 추가 Google 권한·offline access 요청 거부

### 실제 Google 검증 (2026-10-18)

개발용 웹 클라이언트와 `wrangler dev`로 실제 브라우저에서 확인했습니다. Picky 앱이나 PWA는 사용하지 않았습니다.

1. 로그인 전 `/api/me`는 401, Google 로그인 시작은 200이었습니다.
2. 동의 화면에 `Picky Development`와 이름·프로필 사진·이메일만 표시됐습니다.
3. Google 콜백 뒤 `/api/me`가 200으로 바뀌고 테스트 계정과 세션 만료 시각을 반환했습니다.
4. 로컬 D1에는 사용자·Google 계정·세션이 각각 1개 생겼고, Google access/refresh/ID 토큰은 저장되지 않았습니다.
5. 로그아웃은 200, 이후 `/api/me`는 401, D1 세션 수는 0이었습니다. 검증 서버는 종료했습니다.

운영 Worker는 배포하지 않았으므로 운영 주소의 로그인은 아직 검증하지 않았습니다.

## 보안 결정

| 주제 | 결정 |
| --- | --- |
| 로그인 방식 | Google 서버 코드 흐름만. 직접 ID 토큰 제출, 이메일/비밀번호, 계정 연결(account linking)은 꺼 두었습니다. |
| Google 토큰 | 신원 확인만 하므로 `databaseHooks`에서 access, refresh, ID 토큰을 저장 전에 비웁니다. `access_type=offline`과 `include_granted_scopes`도 요청하지 않습니다. [인증 훅](https://better-auth.com/docs/concepts/hooks)에서 호출자의 `scopes`·`additionalParams`를 거부해 이 범위를 유지합니다. |
| origin | `Origin`이 있으면 허용 목록과 정확히 일치해야 하고, 쓰기 요청(POST 등)은 `Origin`이 없어도 거부합니다. CORS는 일치한 origin 하나만 에코하고 `credentials`를 허용합니다. |
| 오픈 리디렉션 | Better Auth `trustedOrigins`에 허용 목록만 넣었습니다. 와일드카드는 설정 단계에서 거부합니다. |
| 쿠키 | `HttpOnly`, `SameSite=Lax`, 이름 접두사 `picky`. `BETTER_AUTH_URL`이 https이면 `Secure`와 `__Secure-`가 붙습니다. 쿠키 캐시는 꺼서 로그아웃이 즉시 적용됩니다. |
| rate limit | D1 `rateLimit` 테이블에 저장합니다. 로그인 시작 분당 10회, 콜백 분당 20회, 그 밖의 인증 경로 분당 120회입니다. 키는 `cf-connecting-ip`이고, 이 헤더가 없으면 제한이 빠지지 않도록 400으로 거부합니다. |
| 텔레메트리 | Better Auth 텔레메트리를 끕니다. |
| 오류 | 처리 못 한 예외는 `{"error":"internal_error"}` 500으로 숨기고 시크릿을 로그에 남기지 않습니다. |

## 배포 (아직 하지 않음)

원격 D1과 Google 설정만 준비했습니다. Worker 배포, 원격 시크릿 등록, 공개 로그인 전환은 별도 요청이 있을 때 진행합니다.

공개 전에는 `picky.day/privacy/`에 계정 데이터(이메일·이름·프로필 이미지·Google 계정 식별자), 세션의 IP·user-agent, Cloudflare 저장, 보관 기간과 삭제 방법을 반영해야 합니다. 현재 공개 정책은 이 계정 백엔드를 설명하지 않습니다. 운영 프로젝트의 미사용 OAuth 클라이언트·이전 승인 도메인도 점검한 뒤, [브랜드 검증](https://developers.google.com/identity/protocols/oauth2/production-readiness/brand-verification)과 도메인 소유권 확인을 진행합니다. 기본 신원 범위만 쓰더라도 브랜드 표시 검증은 별개입니다.

배포를 승인받은 뒤의 순서입니다.

1. 필요한 경우 `pnpm exec wrangler login`으로 Cloudflare에 인증하고, `pnpm exec wrangler whoami`로 `wrangler.jsonc`의 계정에 접근 가능한지 확인합니다.
2. `pnpm exec wrangler d1 migrations apply DB --remote`로 아직 적용하지 않은 마이그레이션을 적용합니다 ([명령 문서](https://developers.cloudflare.com/d1/wrangler-commands/)). 이미 적용한 `0001_init.sql`은 다시 만들지 않습니다.
3. 클라이언트 origin과 네이티브 로그인 인계 방식을 확정합니다. 웹의 정확한 origin만 `ALLOWED_ORIGINS`에 추가합니다.
4. `pnpm exec wrangler deploy`로 첫 Worker를 만듭니다. 시크릿이 없으므로 이 단계의 API는 503으로 닫혀 있습니다.
5. `pnpm exec wrangler secret bulk .secrets/worker-production.json`으로 운영 시크릿을 등록합니다 ([시크릿 문서](https://developers.cloudflare.com/workers/configuration/secrets/)). 개발용 자격 증명을 올리지 마세요.
6. `https://api.picky.day/health`, 실제 Google 로그인·세션 조회·로그아웃을 확인합니다. 개인정보처리방침과 브랜드 준비까지 끝낸 뒤 운영 OAuth를 In production으로 전환합니다.

## 클라이언트를 붙일 때 알아 둘 점

- 웹 클라이언트는 `credentials: "include"`로 `POST /api/auth/sign-in/social`을 부르고, 응답의 `url`로 브라우저를 보냅니다. 로그인이 끝나면 API 도메인 쿠키가 생기고 브라우저는 `callbackURL`로 돌아옵니다.
- 상태 쿠키와 세션 쿠키는 `SameSite=Lax`입니다. `api.picky.day`와 다른 사이트(예: tailnet 주소로 열린 PWA)에서 cross-site `fetch`로 로그인을 시작하면 상태 쿠키도 저장되지 않아 Google 콜백부터 실패합니다. CORS origin만 추가해서 해결되지 않습니다. 같은 site의 프런트엔드를 쓰거나 API origin에서 로그인을 시작하고 별도 토큰 인계를 설계해야 합니다. Mac 앱과 PWA의 인계 방식은 아직 정하지 않았습니다.
- Mac 앱의 네이티브 로그인 인계가 정해지면 `Origin`이 없는 요청 정책(현재는 쓰기 요청 거부)을 함께 다시 정해야 합니다.

## 알려진 한계

- Better Auth 1.7.10의 Google 코드 흐름은 토큰 엔드포인트에서 TLS로 직접 받은 ID 토큰의 서명과 `aud`를 다시 검증하지 않고 프로필을 읽습니다. 현재는 이 공급자 응답과 클라이언트 시크릿·PKCE로 보호한 코드 교환을 신뢰합니다. 직접 ID 토큰 제출은 별도로 차단했으며, 독립적인 ID 토큰 검증을 구현했다고 보장하지 않습니다.
- 세션에는 Better Auth 기본대로 IP와 user-agent가 저장됩니다.
- `get-session`에는 인증 경로의 기본 한도(분당 120회)를 적용합니다. `/api/me`는 Better Auth 경로가 아니라서 D1 rate limit 대상이 아닙니다.
- `cf-connecting-ip`의 신뢰는 운영 Cloudflare 엣지에 한정됩니다. 로컬 Miniflare는 호출자가 넣은 이 헤더를 보존할 수 있으므로 로컬 서버를 외부에 노출하지 마세요.
- `@cloudflare/vitest-pool-workers@0.23.0`은 `@cloudflare/vitest-plugin`으로 이름이 바뀌었고 더는 갱신되지 않습니다. 지정된 버전을 그대로 썼고, Vitest는 4.x에 고정했습니다. 번들된 workerd가 지원하는 최신 호환 날짜가 `2026-08-22`라서 `compatibility_date`를 그 값으로 두었습니다.
