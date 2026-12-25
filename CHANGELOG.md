# Changelog

## [0.8.1](https://github.com/maxnag/chergovyi/compare/v0.8.0...v0.8.1) (2026-12-25)


### Bug Fixes

* **watcher:** keep attempts while the agent cannot run and log health changes only ([#26](https://github.com/maxnag/chergovyi/issues/26)) ([cfbfc70](https://github.com/maxnag/chergovyi/commit/cfbfc704ac1434289ead2d25ef3539011c787bf1))

## [0.8.0](https://github.com/maxnag/chergovyi/compare/v0.7.1...v0.8.0) (2026-12-20)


### Features

* **health:** tell which part of a target is down ([#23](https://github.com/maxnag/chergovyi/issues/23)) ([4410be3](https://github.com/maxnag/chergovyi/commit/4410be30da6c7b451bdf74bca6b43f9e87732014))

## [0.7.1](https://github.com/maxnag/chergovyi/compare/v0.7.0...v0.7.1) (2026-12-15)


### Bug Fixes

* **deploy:** let version bumps through the release gate and retry held fixes ([#21](https://github.com/maxnag/chergovyi/issues/21)) ([d337159](https://github.com/maxnag/chergovyi/commit/d337159a0d831f93628b32e5b188793121a69788))

## [0.7.0](https://github.com/maxnag/chergovyi/compare/v0.6.0...v0.7.0) (2026-12-15)


### Features

* **deploy:** deploy releases with merged fixes and roll them back by health ([#19](https://github.com/maxnag/chergovyi/issues/19)) ([b19d84b](https://github.com/maxnag/chergovyi/commit/b19d84bf67305c3b244cd608b65cdb38d61d5a60))

## [0.6.0](https://github.com/maxnag/chergovyi/compare/v0.5.0...v0.6.0) (2026-12-15)


### Features

* **fix:** push committed fixes and follow their pull requests on GitHub ([#17](https://github.com/maxnag/chergovyi/issues/17)) ([6441c54](https://github.com/maxnag/chergovyi/commit/6441c54216cc396db676b97a6858b6cb5e9fa360))

## [0.5.0](https://github.com/maxnag/chergovyi/compare/v0.4.0...v0.5.0) (2026-12-13)


### Features

* **fix:** check the base first and repeat fixes that did not finish ([#15](https://github.com/maxnag/chergovyi/issues/15)) ([7fa1c23](https://github.com/maxnag/chergovyi/commit/7fa1c2359feea4bf234d9997ee4986de90996823))

## [0.4.0](https://github.com/maxnag/chergovyi/compare/v0.3.1...v0.4.0) (2026-12-13)


### Features

* **fix:** fix code_bug incidents in a worktree up to a local commit ([#13](https://github.com/maxnag/chergovyi/issues/13)) ([de800c5](https://github.com/maxnag/chergovyi/commit/de800c50a01f55aacc839e56a5fb5efb753e5faf))

## [0.3.1](https://github.com/maxnag/chergovyi/compare/v0.3.0...v0.3.1) (2026-12-13)


### Bug Fixes

* **agent:** run the agent without memory, session or prompt history ([#11](https://github.com/maxnag/chergovyi/issues/11)) ([f26dab9](https://github.com/maxnag/chergovyi/commit/f26dab9c832280125c56890d9df1a813e309a1c1))

## [0.3.0](https://github.com/maxnag/chergovyi/compare/v0.2.2...v0.3.0) (2026-12-13)


### Features

* **agent:** choose the runner and the model of each agent task ([#9](https://github.com/maxnag/chergovyi/issues/9)) ([557062f](https://github.com/maxnag/chergovyi/commit/557062f186ae6bfa57783be34bcf4f9a6ac4d875))

## [0.2.2](https://github.com/maxnag/chergovyi/compare/v0.2.1...v0.2.2) (2026-12-13)


### Bug Fixes

* **agent:** pass a JSON Schema Claude Code accepts ([#7](https://github.com/maxnag/chergovyi/issues/7)) ([5e487cc](https://github.com/maxnag/chergovyi/commit/5e487cc70c73534a0a61b2703f4863734070a4af))

## [0.2.1](https://github.com/maxnag/chergovyi/compare/v0.2.0...v0.2.1) (2026-12-13)


### Bug Fixes

* **tickets:** read YouTrack field types a team member can see ([#5](https://github.com/maxnag/chergovyi/issues/5)) ([e8abc9f](https://github.com/maxnag/chergovyi/commit/e8abc9f0a0e1ecaf416d9ea1a1720bcc13433fc4))

## [0.2.0](https://github.com/maxnag/chergovyi/compare/v0.1.0...v0.2.0) (2026-12-13)


### Features

* watcher and triage agent ([#1](https://github.com/maxnag/chergovyi/issues/1)) ([b6b0c55](https://github.com/maxnag/chergovyi/commit/b6b0c55998f7b60e394195e259a7fa4d0dafb8bf))


### Bug Fixes

* races in the state files, found by the new unit tests ([#4](https://github.com/maxnag/chergovyi/issues/4)) ([19f52fe](https://github.com/maxnag/chergovyi/commit/19f52fe8f0cdefc0b0f35d0c606b15d98910f6ac))
