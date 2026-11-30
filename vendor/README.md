# Vendored Native Baileys package

`baileys-native-14f42c.tgz` is a prebuilt npm package made from the Baileys commit
`14f42ced171f6f18ca23094e96249bdedbb2384f`. That commit contains the Native Bot
(`@bot` / `msmsg`) support required by this project.

The archive is intentionally vendored because installing the GitHub dependency
at runtime makes npm run Baileys' TypeScript `prepare` build inside a temporary
git dependency. Some hosts kill that nested build with `SIGKILL`. The archive
already contains the compiled `lib/` and `WAProto/` files, so deployment only
installs its runtime dependencies.

The package name inside the archive is normalized to
`@whiskeysockets/baileys` so the external dependency health check can validate
it correctly. To update it, build the exact upstream commit, run `npm pack
--ignore-scripts`, normalize the package name, and use a new filename containing
the new commit hash.
