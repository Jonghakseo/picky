# web/ui: what every Picky page shares

Code lives here when it draws or decides from the values it is given (view models, actions, copy, sizes). It stays in
the app when it knows how they arrive or where the page runs: the transport and gateway messages (their types are fine),
stores, pairing, push, the service worker, routes, browser history, or a layout only that app has. What a view needs from
its page comes in through props or the `picky:` names in `src/standalone`, never an import of an app. Apps use `@ui/<path>`.
