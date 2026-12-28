# Changelog

All notable changes to this project will be documented in this file. See [commit-and-tag-version](https://github.com/absolute-version/commit-and-tag-version) for commit guidelines.

## [5.9.0](https://github.com/sarakusha/gmib/compare/v5.8.5...v5.9.0) (2026-12-28)

### Features

* add local NovaStar diagnostics and reversible cabinet tests ([73acd79](https://github.com/sarakusha/gmib/commit/73acd79cec711a091c41da49585588d0562ad164))
* add whole-screen tests and sequential cabinet checks to NovaStar diagnostics ([58f1673](https://github.com/sarakusha/gmib/commit/58f16733e5a3e05141b4fd85be2f4a1c819d545d))
* cache NovaStar card models by connection and screen layout ([04c32ee](https://github.com/sarakusha/gmib/commit/04c32ee9bc7677a65cc4a29853d5a560be42d047))
* connect NovaStar controllers over USB and use published diagnostics ([1bad331](https://github.com/sarakusha/gmib/commit/1bad3315f6b1f115a59e7b540984c8bee88b8279))
* **nibus:** show Minihost telemetry as each module responds ([f55932a](https://github.com/sarakusha/gmib/commit/f55932a4d6e07abb4e372ddbf21c928edd227b6f))
* **novastar:** show cabinet diagnostics as replies arrive ([4e6e99d](https://github.com/sarakusha/gmib/commit/4e6e99d9fbd5fd25c8260b779ee1c759b3ef8bce))
* persist NovaStar USB port assignments per screen ([e10a674](https://github.com/sarakusha/gmib/commit/e10a674b142450ef2b311f455c28f48a217e664c))
* route screen brightness to assigned NovaStar USB controllers ([a54ed2e](https://github.com/sarakusha/gmib/commit/a54ed2ea0edea5a96e1067b428d51801d0605157))
* run and switch NovaStar cabinet tests from the toolbar and grid ([2db517b](https://github.com/sarakusha/gmib/commit/2db517bf1f1c97d58c56c4e3b067cfcae0668da1))
* show NovaStar receiving card models in configuration and firmware checks ([1fbd745](https://github.com/sarakusha/gmib/commit/1fbd745c7cbfff8110e5a6657ed8c52c7de6afb9))
* show receiving card models and counts in NovaStar diagnostics ([7aee76a](https://github.com/sarakusha/gmib/commit/7aee76a2af384fd3bc40c634f0d3323b0ff29175))
* unify device diagnostics and show Ethernet status in the cabinet grid ([ed2b49f](https://github.com/sarakusha/gmib/commit/ed2b49fee08ab618c0ba3c65023c2209cb690ae2))

### Bug Fixes

* apply only current player save responses ([5d9ed5f](https://github.com/sarakusha/gmib/commit/5d9ed5f1c5e6caf6b8b96a45cd2482d9164abd50))
* apply only current playlist save responses ([6460e64](https://github.com/sarakusha/gmib/commit/6460e645227f08b62a9974daa1f66d8606ebf201))
* await and isolate batched NiBUS property writes ([8af2227](https://github.com/sarakusha/gmib/commit/8af222753a59f42f91d9ba5c0b1404b4150cb6ef))
* base overheat limits on each screen's commanded brightness ([6a38677](https://github.com/sarakusha/gmib/commit/6a386770554f8f4fa86998eca2cf7ad4e8888292))
* **brightness:** follow the local clock across daylight saving changes ([1b120a3](https://github.com/sarakusha/gmib/commit/1b120a3bb5007eb55574e7acdd41583a00629628))
* clarify device group headings and avoid duplicate dividers ([74f2d31](https://github.com/sarakusha/gmib/commit/74f2d3137752811b285df6c92e4b2845b6c51f02))
* confirm reboot of the matching Charon gateway by Ethernet MAC ([d95438e](https://github.com/sarakusha/gmib/commit/d95438e816523a163a296a9c44f54db6e7b4b6d6))
* disable player Next when no playlist item is available ([e4e946a](https://github.com/sarakusha/gmib/commit/e4e946a71f76369d0dde2f4b18104e24f0b0f847))
* dispatch NiBUS brightness without delaying other property edits ([d72fc01](https://github.com/sarakusha/gmib/commit/d72fc01988330956411099d200157e7c197ea01f))
* enforce all active overheat limits on shared Minihosts ([01eeedf](https://github.com/sarakusha/gmib/commit/01eeedfac0b94398d24a3c3994e20b4d1800ebd9))
* exclude invalid Minihost temperatures from history and cooling decisions ([4d48c26](https://github.com/sarakusha/gmib/commit/4d48c26b759e78ac435a268fe4e1c27f1c4b48e1))
* expire overheat limits by each screen's last successful poll ([69eb13c](https://github.com/sarakusha/gmib/commit/69eb13ce4ff946b84b32268d1e603a9ec7b7ec4a))
* expire sensor readings independently at the brightness deadline ([0e5877c](https://github.com/sarakusha/gmib/commit/0e5877c21a0ecd9be44b6bed52d9a7572a0594cb))
* fail over NovaStar list reads without replaying commands ([7059248](https://github.com/sarakusha/gmib/commit/7059248f37ee196931c4eaf06e942697441dccd2))
* guard scheduler result writes by schedule revision ([7b69cc3](https://github.com/sarakusha/gmib/commit/7b69cc36023c7f6a0903c9ff432be37535f480fe))
* highlight NovaStar cabinets in white and match the Ethernet icon ([b270787](https://github.com/sarakusha/gmib/commit/b2707875fed9fe2cf0ab147f3bb8c8c07d2a946d))
* isolate brightness writes from controller configuration and readback ([c9dc974](https://github.com/sarakusha/gmib/commit/c9dc9746958a710cfe7a226f183a59bc2a61cc70))
* isolate Minihost telemetry results by poll ([f0179e5](https://github.com/sarakusha/gmib/commit/f0179e5f2c5a9b18b0b6ebe992018e40dadf447f))
* isolate overheat readings by screen and serialize polls per connection ([2e100df](https://github.com/sarakusha/gmib/commit/2e100df9689b6377cf77a912a70e0f1a2e9c35d9))
* isolate playlist writes and roll back incomplete copies ([4c66f89](https://github.com/sarakusha/gmib/commit/4c66f8919b6ca9e05e0f78e6038dc0cd42944bad))
* keep NiBUS discovery running on healthy connections ([2278557](https://github.com/sarakusha/gmib/commit/22785573ece16d304e71fa1b38e285db05c7ea1b))
* make playlist media search case-insensitive ([22937a3](https://github.com/sarakusha/gmib/commit/22937a3ff2a646676a0a2d6e3ffb85a86fa12c58))
* notify all editors of playlist changes ([177f14f](https://github.com/sarakusha/gmib/commit/177f14f35c5b99a5507384defd3f6e0c00dd034a))
* pace brightness updates per device and preserve HID direction changes ([09c13a3](https://github.com/sarakusha/gmib/commit/09c13a3de777a10970dee9e8269aa0d2a18a9a61))
* **plugins:** report catalog install failures and await archive installation ([95b8201](https://github.com/sarakusha/gmib/commit/95b8201cf8db720dcb2e5ad4746c0aba0c8231f6))
* preserve fractional temperatures in compatible health snapshots ([6a36733](https://github.com/sarakusha/gmib/commit/6a367338ad689bdf1684dae1cd50dd4f199beb31))
* preserve playlist edits during live refreshes ([8fed851](https://github.com/sarakusha/gmib/commit/8fed8510e09fbe3fee09fc733dcb2658217a68fb))
* preserve port colors on unresponsive NovaStar cards ([269f55f](https://github.com/sarakusha/gmib/commit/269f55f6e9d25b4fe6be70ca0e886f240e75aa54))
* prevent invalid firmware coordinates from selecting another module ([ff1f46f](https://github.com/sarakusha/gmib/commit/ff1f46f6aebc949fb78dae54e6bbe7312d16ee3a))
* prevent Minihost telemetry timestamp collisions and log write failures ([21f5502](https://github.com/sarakusha/gmib/commit/21f550277d106e5c7eadf162b6b77abd748cad71))
* recover overheat monitoring after telemetry failures ([b8ee1e0](https://github.com/sarakusha/gmib/commit/b8ee1e04eda69b7e45de6a49e4d0afdbec03cf27))
* refresh Bonjour services and publications when interfaces change ([ed77fef](https://github.com/sarakusha/gmib/commit/ed77fef17eb5c29b6638fdb3dee42c2789afab9f))
* reject brightness commands without an available controller ([ca99b26](https://github.com/sarakusha/gmib/commit/ca99b26597806b728a1a5bfceb1544ac57a9b55d))
* reject scheduled Next without a playlist item ([f8ae32a](https://github.com/sarakusha/gmib/commit/f8ae32aa2122a3ccdaba585e7154521fd69257c1))
* release brightness limits and ignore cancelled overheat polls ([55796b8](https://github.com/sarakusha/gmib/commit/55796b8fd564dbed1ddbab18e01aa24c928364da))
* release NiBUS device busy state after property refresh failures ([cc6edf6](https://github.com/sarakusha/gmib/commit/cc6edf60cf25fc804e7272b8a87edd2843f93140))
* release player load listeners on finite playback cancellation ([6fc0151](https://github.com/sarakusha/gmib/commit/6fc01514cb6e97426aaab926cc9e1ce417b6b815))
* report failed Taurus brightness changes ([7034341](https://github.com/sarakusha/gmib/commit/703434197510569457309c349e6c0cf6ab552c5c))
* report rejected NovaStar screen parameter writes ([acbd204](https://github.com/sarakusha/gmib/commit/acbd204da944932e2a725188b3153af820d3c510))
* report screen output failures in scheduled tests ([4d10564](https://github.com/sarakusha/gmib/commit/4d10564efe8ceb217cfa5073e5e05e0e7600bb2c))
* report the outcome of each screen output update ([ac317e5](https://github.com/sarakusha/gmib/commit/ac317e55f91973cab6d7c2595b4d345cae0672a9))
* respect omitted and empty Minihost telemetry selections ([8a5c798](https://github.com/sarakusha/gmib/commit/8a5c7980ce24942d17c90776c58d051bf11639ad))
* restore and coalesce NovaStar brightness readback ([9b5030a](https://github.com/sarakusha/gmib/commit/9b5030acf15484890aa28d8250ff08f989346f14))
* restore confirmed NovaStar screen values after failed writes ([cbf89df](https://github.com/sarakusha/gmib/commit/cbf89df213ace8d690cf87c625ad6591236804de))
* restore Minihost telemetry controls after failed polls ([5ad376d](https://github.com/sarakusha/gmib/commit/5ad376d083bf63183f94695ae5a7cbeea89827c3))
* restrict initial Bonjour packets and retire superseded announcements ([ab3788a](https://github.com/sarakusha/gmib/commit/ab3788aa327d64f43b003b2023b63f50923c778f))
* resume NovaStar master election after local transport removal ([4655ddd](https://github.com/sarakusha/gmib/commit/4655ddd6f9583d5c5096c218ce508bbecc4a22a3))
* retain brightness limits after partial Minihost module polls ([2e6d3f9](https://github.com/sarakusha/gmib/commit/2e6d3f928f69554e8bdb893571ed624aca526ab7))
* retain live IPv4 addresses for the same NovaStar master ([a3b7a7e](https://github.com/sarakusha/gmib/commit/a3b7a7efd774cb88edee317db87e9118ded0c46d))
* **scheduler:** validate job inputs and preserve recurring occurrences ([e2f33fd](https://github.com/sarakusha/gmib/commit/e2f33fd3a3fc0f4e2d7552b400e0626a1fe1777c))
* serialize overlapping runs and isolate cancellation signals ([f7ba135](https://github.com/sarakusha/gmib/commit/f7ba1351720fc1ea2c46894f0dcbebedc97853bd))
* serialize playlist edits and reject stale snapshots ([b2b2c3d](https://github.com/sarakusha/gmib/commit/b2b2c3d6845dfcd16fe44f78233a4b4961873fe3))
* skip unsupported module polling on Minihost 2.06 ([5aa0a34](https://github.com/sarakusha/gmib/commit/5aa0a344109ceec05b52f1792c890838efd28a1e))
* sort module temperatures numerically for overheat protection ([4759def](https://github.com/sarakusha/gmib/commit/4759def2fa6bd5a85e441f2b2eb1937a17d907be))
* stop failed Minihost upgrades and route module retries to the right device ([6670fa8](https://github.com/sarakusha/gmib/commit/6670fa81aeb8028cb9ae533c95e24bc2028b58a4))
* stop NovaStar telemetry after cancellation ([4a4fe83](https://github.com/sarakusha/gmib/commit/4a4fe8382175fae12ca23d10d73cbb265cf45e21))
* suppress stale scheduler results and notifications ([1200221](https://github.com/sarakusha/gmib/commit/120022109285f8910503817744b2807d6fcd09de))
* sync the overheat timer with loaded configuration ([6eee0d9](https://github.com/sarakusha/gmib/commit/6eee0d95a83dcf4c5ec3adb0a24a514ed6f36db0))
* use median illuminance for automatic brightness ([f03edf4](https://github.com/sarakusha/gmib/commit/f03edf4996234729a8af4159191aae863a3d130f))
* use Minihost geometry and device limits for module polling ([c454e09](https://github.com/sarakusha/gmib/commit/c454e09e4f414e238f98c64a75ddb4b90d624871))
* validate Minihost MODUL response lengths before decoding ([f2332e2](https://github.com/sarakusha/gmib/commit/f2332e2a5d945fd9b732ef7be63390c1fa61ba86))
* verify Minihost module and parameter selection before reading telemetry ([11cd566](https://github.com/sarakusha/gmib/commit/11cd56621ca1d123dcfd2cb7b688ec81641472bc))

## [5.8.5](https://github.com/sarakusha/gmib/compare/v5.8.4...v5.8.5) (2026-12-21)

### Features

* add a separate Mac Intel build and isolate legacy updates ([e0a5ba2](https://github.com/sarakusha/gmib/commit/e0a5ba237cf4993600ea3ef7f504e7543aa9452e))
* **win7:** build isolated x64 packages with Electron Legacy ([ef0cb97](https://github.com/sarakusha/gmib/commit/ef0cb97105a55e60ec3b171be17289af9534bf9e))

### Bug Fixes

* **player:** show connection loss and restore remote player events ([36c898f](https://github.com/sarakusha/gmib/commit/36c898f0de1e700255c6d3043c3f7cc0ae4dc93c))
* **taurus:** restore USB detection and route protection on Windows 7 ([15dfa36](https://github.com/sarakusha/gmib/commit/15dfa36891e53e4bf7382299ce0762ad7c67df70))

## [5.8.4](https://github.com/sarakusha/gmib/compare/v5.8.3...v5.8.4) (2026-12-18)

### Features

* **kiosk:** require disk selection and confirmation before installation ([4b54717](https://github.com/sarakusha/gmib/commit/4b547178d6774749741ce964dfa4c9a494c8bdfd))
* **taurus:** support opt-in USB RNDIS on macOS ([fc3948b](https://github.com/sarakusha/gmib/commit/fc3948b8d325658f1f1a2a85996cb09a1bcfee32))

### Bug Fixes

* **kiosk:** hide management tabs and keep outputs in transparent fullscreen windows ([57625e6](https://github.com/sarakusha/gmib/commit/57625e60f295330dda856b9eff2f841e023dc351))
* **kiosk:** make installer revision optional by default ([04143b7](https://github.com/sarakusha/gmib/commit/04143b7ab3d5a65b79f7a44b84722f6ca11962d9))
* **kiosk:** select the largest internal disk before autoinstall ([7e229d6](https://github.com/sarakusha/gmib/commit/7e229d6610040beee14e59204240f2dafaecf114))
* **kiosk:** skip customer key import for Ventoy and ambiguous media ([08b2ba9](https://github.com/sarakusha/gmib/commit/08b2ba9a96d29c39c30c12aa259ed6a4cd92ce30))
* **kiosk:** wait for the primary GPU before starting Cage ([83d835d](https://github.com/sarakusha/gmib/commit/83d835d4e6ce27425d4abd7a057d968395a5a2c8))
* **player:** resume interrupted media downloads and show progress ([a505567](https://github.com/sarakusha/gmib/commit/a505567e87e8de4c123096c7b14c2bfc670f7e62))
* refresh GMIB master access after sign-in ([10982ff](https://github.com/sarakusha/gmib/commit/10982ffe4f0240468d3814f178c2b4ccb85dab9e))
* **taurus:** show USB icon for active RNDIS connections ([422a082](https://github.com/sarakusha/gmib/commit/422a082956910121d5f0ca79c1bb9885b32afbfa))

## [5.8.3](https://github.com/sarakusha/gmib/compare/v5.8.2...v5.8.3) (2026-12-18)

### Features

* group Charon and NovaStar devices by GMIB host ([220750e](https://github.com/sarakusha/gmib/commit/220750e20703a91f1677a911ea16b9bc9973ab50))
* retry loading the device list from the GMIB master ([1edd16d](https://github.com/sarakusha/gmib/commit/1edd16d10e13042f5565f0ffaaceb9d331607484))

### Bug Fixes

* follow advertised Charon owner addresses across mDNS reflectors ([8755754](https://github.com/sarakusha/gmib/commit/8755754ce7f0bcec74de9059527764e3ff104a8d))
* use block containers for plugin list details ([3a8f881](https://github.com/sarakusha/gmib/commit/3a8f88169adb4bcddf3d423b3c6849a17960855e))

## [5.8.2](https://github.com/sarakusha/gmib/compare/v5.8.1...v5.8.2) (2026-12-18)

### Features

* group network devices under the elected NovaStar master ([9778830](https://github.com/sarakusha/gmib/commit/9778830f53f3652b9d21ab7dbd8ea6bb762eeadf))
* prioritize NovaStar network masters across GMIB hosts ([d8145b4](https://github.com/sarakusha/gmib/commit/d8145b4a32630ce0574b4881789682c7526ab3d3))

### Bug Fixes

* follow network device events from the NovaStar master ([48c856c](https://github.com/sarakusha/gmib/commit/48c856cbe1c07c0846587e63225c0d6d3e3b4c16))
* keep NovaStar USB local and offer sign-in to the network master ([852f1c4](https://github.com/sarakusha/gmib/commit/852f1c4cdbc923117988ab058dc4e161e846cdc2))

## [5.8.1](https://github.com/sarakusha/gmib/compare/v5.8.0...v5.8.1) (2026-12-17)

### Features

* add Ethernet diagnostics for NovaStar receiving cards ([75f3183](https://github.com/sarakusha/gmib/commit/75f31830119bf73daba9b98e0fc76c1d09c82666))
* align Taurus configuration and card selection with NovaStar Classic ([8d243a3](https://github.com/sarakusha/gmib/commit/8d243a32a9b90b338b71a34be4182c943b2b0222))
* back up NovaStar receiving cards and topology to OSCFG ([8ea3629](https://github.com/sarakusha/gmib/commit/8ea3629e23cca6ef387424863bb437f31ece2197))
* compare NovaStar cabinet layouts in SCR previews ([04b6248](https://github.com/sarakusha/gmib/commit/04b6248a98ba88f582e867947ec4f16c73249316))
* confirm NovaStar RCFGX size and driver mismatches ([98d7d9e](https://github.com/sarakusha/gmib/commit/98d7d9ef0c3de421de016c737a5606e63f7ef885))
* enable cabinet mapping on authenticated Taurus players ([e0b41d9](https://github.com/sarakusha/gmib/commit/e0b41d91613d47b319e3fc803250ea17f55843a2))
* enable Ethernet diagnostics for authenticated Taurus players ([5477a72](https://github.com/sarakusha/gmib/commit/5477a721d608891189f794ab72e906e93e676c57))
* follow Charon BUSY replies through the GMIB holding the gateway ([c6ee5a2](https://github.com/sarakusha/gmib/commit/c6ee5a2a8f9211d618849c5a8f42656d417729f2))
* manage manual Charon IPv4 addresses from Devices ([77862e3](https://github.com/sarakusha/gmib/commit/77862e3a63349f29f01a1b3b6dedd92f7d471c56))
* move Ethernet diagnostics to the telemetry toolbar ([af16d50](https://github.com/sarakusha/gmib/commit/af16d503278dead5678aea211ab01e3cf3270f45))
* preview and save module calibration separately on MCTRL and Taurus ([e4f002f](https://github.com/sarakusha/gmib/commit/e4f002f8d2a7b861db969ff90ee050cea372b334))
* preview original NovaStar topology and export current SCR ([74d5782](https://github.com/sarakusha/gmib/commit/74d57828e15da41c0fe36495d1854aad86451299))
* report progress for NovaStar receiving card operations ([faabda6](https://github.com/sarakusha/gmib/commit/faabda685346430125e3d12c3d86252d4a68fa55))
* restore mapped NovaStar card profiles from OSCFG ([706a1ce](https://github.com/sarakusha/gmib/commit/706a1ce33750756ab562cbe80cc96edabaae7703))
* save verified NovaStar card settings without retransmitting RCFGX ([03ba642](https://github.com/sarakusha/gmib/commit/03ba6424fc702b7b84a1cc711218114905a95596))
* select NovaStar receiving cards by sender port ([29bfac9](https://github.com/sarakusha/gmib/commit/29bfac902c48fc6495917dc78f36a36e2166f52c))
* share Charon gateways through the elected GMIB master ([f8dbfe8](https://github.com/sarakusha/gmib/commit/f8dbfe812ddf58656256ec4dc7747b12baf66548))
* share port-colored telemetry across NovaStar devices ([b363842](https://github.com/sarakusha/gmib/commit/b363842bfc56313b69bc348cc3b4695330622eef))
* show Charon connection help on demand ([60de875](https://github.com/sarakusha/gmib/commit/60de875765033ba023d7a68f04ac17c940a6f1a9))
* show Taurus telemetry with consistent NovaStar port colors ([a4a92cf](https://github.com/sarakusha/gmib/commit/a4a92cf6bed6a50d1df4daefdef535ed835d3f32))
* support Taurus configuration through the NovaStar master ([b078725](https://github.com/sarakusha/gmib/commit/b0787253456004c1ed2be4308cc5d285917ca0f7))
* unify NovaStar configuration actions and card selection ([3dd7cd8](https://github.com/sarakusha/gmib/commit/3dd7cd82b18d40d3e4ad31a39d724554e8b8eaeb))
* verify Taurus SCR round trips ([fef6b35](https://github.com/sarakusha/gmib/commit/fef6b3554415676140042bd1a1da57ff400034a7))

### Bug Fixes

* bound NovaStar discovery and list requests ([66c2666](https://github.com/sarakusha/gmib/commit/66c266661b24949b3cd60b98a659135edfad743b))
* clarify NiBUS device search in the toolbar and dialog ([c28e4ae](https://github.com/sarakusha/gmib/commit/c28e4ae2f18198aaeb7889b19070a54eb9c07954))
* improve Ethernet help readability and table spacing ([2d1e358](https://github.com/sarakusha/gmib/commit/2d1e358b88b0609a852da99e29a15c84658a0796))
* keep connection icons clear of device labels ([c74696a](https://github.com/sarakusha/gmib/commit/c74696a6c8ddee6994a4d305ac5fe856a1010c60))
* keep long filenames within the file picker ([63aed65](https://github.com/sarakusha/gmib/commit/63aed65928f2782adcfa3d7236d48d6b83ad24cf))
* omit echoed NovaStar tables from OSCFG and report affected cards ([59fdfd9](https://github.com/sarakusha/gmib/commit/59fdfd960b1bbc119e30ddf84c28c98708d04acb))
* preflight all selected NovaStar cards before NCP writes ([cab3e57](https://github.com/sarakusha/gmib/commit/cab3e574ef13be5a2238446947b68324aa8991f2))
* reconnect USB NovaStar controllers after power loss ([ac3e24e](https://github.com/sarakusha/gmib/commit/ac3e24ebd37d6d0f654f4f92f76df511c419ce53))
* recover NovaStar discovery when the master disappears ([4a7fcdc](https://github.com/sarakusha/gmib/commit/4a7fcdcdb68f006d0d3d8cd8b879a84b6535c244))
* register existing USB controllers with the new NovaStar master ([1f56543](https://github.com/sarakusha/gmib/commit/1f565439c927d58f94830fb14abf9eeb81849510))
* reject stale NovaStar topology writes and restores ([ff47283](https://github.com/sarakusha/gmib/commit/ff47283f466d438da534835fe3dc45ae85845727))
* separate topology and receiving card controls in NovaStar configuration ([efda7bc](https://github.com/sarakusha/gmib/commit/efda7bcb49e5553d4aac735275605566da2e330f))
* show excluded card notice only when confirming topology changes ([367e0de](https://github.com/sarakusha/gmib/commit/367e0def5f3a2b74bd3dc9b009d8dc9c9cd71a0d))
* show NCP flash saves only at confirmation and preview erasure ([dd99282](https://github.com/sarakusha/gmib/commit/dd99282be83d83f0d8e5aa836f175bc9ef845d0c))
* show network icons for Charon and Taurus ([53bfc1d](https://github.com/sarakusha/gmib/commit/53bfc1dde2c97b71b7da99184f21b4c400599b9c))
* use the advertised GMIB master address behind mDNS reflectors ([3b0cad9](https://github.com/sarakusha/gmib/commit/3b0cad994e054e9f531ec50c35570a2222e1f310))
* warn about MCTRL300 virtual mode only for incompatible SCR files ([83eff21](https://github.com/sarakusha/gmib/commit/83eff21de11848399ffbe38cb1742138a0f4e578))

## [5.8.0](https://github.com/sarakusha/gmib/compare/v5.7.8...v5.8.0) (2026-12-16)

### Features

* add Charon firmware updates to the GMIB device tab ([0a8773e](https://github.com/sarakusha/gmib/commit/0a8773ebcd3c4b184a1518c9afe05ea19e4cfaf6))
* discover Charon and search downstream RS-485 devices ([1c885b0](https://github.com/sarakusha/gmib/commit/1c885b01b5acfc25cfab8c1ec0a8eb0f0164c7a2))
* implement Charon firmware transfer and boot verification ([4ec65bb](https://github.com/sarakusha/gmib/commit/4ec65bb0cc648d9dbf7632d6b46e59d88b612353))
* import and persist external NiBUS MIB files ([9843951](https://github.com/sarakusha/gmib/commit/9843951cd6bad2456071730ff5dcfaae7e9b68c6))
* manage external MIB descriptions in GMIB ([1040b84](https://github.com/sarakusha/gmib/commit/1040b84e16151823fad1fda38d29673f45a186e6))
* **novastar:** configure classic controller topology and receiving cards ([cd25d35](https://github.com/sarakusha/gmib/commit/cd25d354a03bf9bfe7f64eeb05542240e0ce1c45))
* **novastar:** toggle cabinet numbers from the device toolbar ([bc6b2c0](https://github.com/sarakusha/gmib/commit/bc6b2c047b0a919b9c81ec8163ca999cb3dba8a2))
* unify mDNS discovery for GMIB and Charon ([0c53098](https://github.com/sarakusha/gmib/commit/0c53098aaaf2f977a5a85b13a6462a991c213fd4))

### Bug Fixes

* attribute playback completions to their start day ([5a85de4](https://github.com/sarakusha/gmib/commit/5a85de422ba2ec87964350c16b1096e92f0ecdcb))
* **deps:** migrate Renovate dashboard configuration ([80acb55](https://github.com/sarakusha/gmib/commit/80acb5568e911d3851c1490d70a115928eb07a97))
* **deps:** restore Renovate with safer update policies ([e8a4b82](https://github.com/sarakusha/gmib/commit/e8a4b82af53d8e61c6e65418638ea0b66c9e0380))
* display NiBUS Unix timestamps in local time ([6a5c146](https://github.com/sarakusha/gmib/commit/6a5c146bd5813b9428e8cb126f8e4fe46d6f4fb6))
* display Unix timestamps from NiBUS descriptions in UTC ([e9d1f1e](https://github.com/sarakusha/gmib/commit/e9d1f1e494dd9f7cdcbc11bd7180c1fb523a2411))
* forward fresh Charon announcements to NiBUS ([aef0e4a](https://github.com/sarakusha/gmib/commit/aef0e4a36db885d5255d00fb86bee32b272d57da))
* gate remote device operations by the connected GMIB version ([4f23f44](https://github.com/sarakusha/gmib/commit/4f23f44ebd02ea8e6a709b62225b18b22ccc8f97))
* hide Taurus USB warnings when no other default route is available ([5e92620](https://github.com/sarakusha/gmib/commit/5e926200e45de4fb00b6c515a329b5d208a04998))
* highlight only unsaved properties in EditCell ([fb82c5c](https://github.com/sarakusha/gmib/commit/fb82c5c34b4089af6ae770ce5ab691da1fb890af))
* **novastar:** migrate to NovaStar 3.0.0 and Taurus 0.4.2 ([a5e329e](https://github.com/sarakusha/gmib/commit/a5e329e15a5cb70f21d2e676ac73212618d067ff))
* open MIB files from the external descriptions dialog ([6eeee6d](https://github.com/sarakusha/gmib/commit/6eeee6d9fb95191a612251805faeb56b23775df5))
* recover NovaStar USB connections after a busy port ([a896dde](https://github.com/sarakusha/gmib/commit/a896dde984a4ce360461d44116ccdd2a29d06c28))
* use smaller filenames in playback statistics ([b96dd46](https://github.com/sarakusha/gmib/commit/b96dd46f0181eaae8ad3a829a18f14381f5f8b61))
* warn only when Taurus USB is selected for internet traffic ([ed2793c](https://github.com/sarakusha/gmib/commit/ed2793c6697956e0128e39918beae8d43659d468))

## [5.7.8](https://github.com/sarakusha/gmib/compare/v5.7.7...v5.7.8) (2026-11-18)

### Features

* expire recurring output scheduler jobs ([418de9c](https://github.com/sarakusha/gmib/commit/418de9cc6a610e1621f8a3be91b04ffd42249c49))
* measure playlist duration with bounded playback observations ([341a4ea](https://github.com/sarakusha/gmib/commit/341a4ea0cea6a37fa5850c34744992c58c345477))
* protect Taurus USB networking from default routes ([91faad0](https://github.com/sarakusha/gmib/commit/91faad0afeab8e92e165cc7be44d568b87daedfc))
* show playlist duration and observed correction ([d5d1ecd](https://github.com/sarakusha/gmib/commit/d5d1ecd78e8d13d35fc3d5b5c1b6babbe3844aaf))

### Bug Fixes

* add timer icon to playlist duration ([51aad2d](https://github.com/sarakusha/gmib/commit/51aad2d8f7c6e9d8688b0a62ffa6c9aacdaa0b6a))
* attach update dialogs to prevent macOS hangs ([dae2cd3](https://github.com/sarakusha/gmib/commit/dae2cd3ff9039556fd008992c5ff2907ee10eb2f))
* hide rounded zero playlist duration correction ([283e77e](https://github.com/sarakusha/gmib/commit/283e77ecd8bdf22ff79c2a920a4f48ef44788db6))
* include playlist fades in duration correction ([6e087ca](https://github.com/sarakusha/gmib/commit/6e087ca353c75389ef7b5558c26abce34703d7f2))
* remove scheduler stop-on-expiry behavior ([bc477fd](https://github.com/sarakusha/gmib/commit/bc477fdff18f6486f1842a6e87ac59a97bd3279d))
* remove verbose playlist duration tooltip ([52747e0](https://github.com/sarakusha/gmib/commit/52747e0e3644518ec3eda663126176747c1c8002))
* wait for output readiness and bound local preview retries ([2ed1c5e](https://github.com/sarakusha/gmib/commit/2ed1c5e1f803c70a2b54a82dbab54a109a24125a))

## [5.7.7](https://github.com/sarakusha/gmib/compare/v5.7.6...v5.7.7) (2026-11-10)

### Features

* add kiosk setup menu for clone preparation ([190eb3e](https://github.com/sarakusha/gmib/commit/190eb3ef03bed2bad4fbdbfe2e3d2266d21e5fef))
* configure kiosk VPN from SSH and console ([43b842b](https://github.com/sarakusha/gmib/commit/43b842b504f833a4bd185129a42d2596a7dc98f9))
* expire recurring player scheduler jobs ([e7a4ac8](https://github.com/sarakusha/gmib/commit/e7a4ac8a55acaa9962d9be2813df88a9ea8c5aa4))
* import customer SSH keys from installer USB ([05517f4](https://github.com/sarakusha/gmib/commit/05517f4a26c436bef8a4358ae73311d64e999edb))
* release kiosk patch3 with unattended VPN setup ([0af9f89](https://github.com/sarakusha/gmib/commit/0af9f89e3d4d36273860a3b868db08a7c7dd0888))
* support multiple SSH keys in kiosk images ([b82021e](https://github.com/sarakusha/gmib/commit/b82021e8a01bd21d02284a860d1c36e6d8ba662e))
* unify GMIB kiosk installer and publication ([a1d7c7b](https://github.com/sarakusha/gmib/commit/a1d7c7b94c14d1370fb267361368ab31700dcffb))

### Bug Fixes

* preserve AppImage restart privileges and launch arguments ([fb4afbc](https://github.com/sarakusha/gmib/commit/fb4afbc62e7065b77b23b5733dcbe796fa7ddd8d))
* serve clone kiosk downloads separately through nginx ([7839071](https://github.com/sarakusha/gmib/commit/7839071e06bbcf3fcb35459ee345174de542ee82))

## [5.7.6](https://github.com/sarakusha/gmib/compare/v5.7.5...v5.7.6) (2026-11-05)

### Features

* add clone-ready kiosk images and first-boot personalization ([e5b1eb9](https://github.com/sarakusha/gmib/commit/e5b1eb902a72b79b4b90740b3f63c02ad629b98d))
* download media library files to local computer ([684fb8d](https://github.com/sarakusha/gmib/commit/684fb8d5bd596c3f832359b5fe3deb86799c9320))
* open remote connections from gmib links ([805db8b](https://github.com/sarakusha/gmib/commit/805db8b04977a48410e15304c7cb3b90fc274b52))

### Bug Fixes

* expose media download in player windows ([2870e24](https://github.com/sarakusha/gmib/commit/2870e243ca8cf214905f5b6373f054b80a0576b9))
* make Vite configs compatible with native loading ([0457bfb](https://github.com/sarakusha/gmib/commit/0457bfb82675abcb0d6e890a191b667ee835dcf9))
* reflect actual player output visibility in previews ([70aa639](https://github.com/sarakusha/gmib/commit/70aa6398cc7debde7389c4ec67e2fac87be154d6))
* remove obsolete Vite config options ([6ea20f0](https://github.com/sarakusha/gmib/commit/6ea20f0e9c95f0c0256f599bbeaaf9f0e7749383))
* resolve player and scheduler type lint errors ([66c08d4](https://github.com/sarakusha/gmib/commit/66c08d4563d40150cf253c9aecbcba3c2fb40f68))
* use static mDNS import in management API ([4d46afd](https://github.com/sarakusha/gmib/commit/4d46afd11ea26f6dfbf1a208738dedde942d6857))
* use system proxy for licensing and plugin downloads ([ae92b6a](https://github.com/sarakusha/gmib/commit/ae92b6ac4c75c4119acb5615b03fa29f959e7833))

## [5.7.5](https://github.com/sarakusha/gmib/compare/v5.7.4...v5.7.5) (2026-11-02)

### Bug Fixes

* include suncalc in packaged runtime dependencies ([6502e62](https://github.com/sarakusha/gmib/commit/6502e62044ee3056c0d0a5c1dee522e60b257dea))

## [5.7.4](https://github.com/sarakusha/gmib/compare/v5.7.3...v5.7.4) (2026-11-02)

### Features

* add serial and environment plugin APIs ([bdacdd9](https://github.com/sarakusha/gmib/commit/bdacdd92854d9348259a693656e6a4662187c61a))
* configure finite playlist runs in player scheduler ([fd27a2f](https://github.com/sarakusha/gmib/commit/fd27a2f3c1ecfa1d267ce0111eb63a0913537c4e))
* execute finite playlist runs with safe completion actions ([b400f15](https://github.com/sarakusha/gmib/commit/b400f1559d79a57824d35c18e11acd9e6cd617e6))
* expose all auto-brightness solar events to plugins ([53512fa](https://github.com/sarakusha/gmib/commit/53512fa93befc676187f6c0ae99387af30c6c005))
* persist finite playlist scheduler parameters ([4653b64](https://github.com/sarakusha/gmib/commit/4653b64a9ec7d15a62dcf68c4cf1adabb881893e))

### Bug Fixes

* guard image imports against excessive memory use ([6990819](https://github.com/sarakusha/gmib/commit/69908199c46c8c02981ada23e2b9a3e87c3fefd3))
* patch KeUSB-24R detection for macOS and Windows ([bbba3a1](https://github.com/sarakusha/gmib/commit/bbba3a19ae8acfcbc6aa441c9907b8a0d61af119))
* persist plugin autostart without changing active output ([d21de05](https://github.com/sarakusha/gmib/commit/d21de051071be7d228524d0b4b2dc9091b4df17c))

## [5.7.3](https://github.com/sarakusha/gmib/compare/v5.7.2...v5.7.3) (2026-10-30)

### Bug Fixes

* Устранено пересечение идентификаторов вкладок GMIB и отдельных окон вывода. Оно могло приводить к ошибке «Управление плагинами доступно только из подключения GMIB» при установке из файла или официального каталога, а также к потере параметров подключения после открытия или закрытия экрана. Параметры IPC определяются по отправившей запрос вкладке.

## [5.7.2](https://github.com/sarakusha/gmib/compare/v5.7.1...v5.7.2) (2026-10-30)

### Bug Fixes

* Исправлено ложное сообщение «Локальный сервер gmib ещё не готов» при запуске плеера и переключении вывода из плагина без открытой локальной вкладки GMIB. Фоновый запуск плеера больше не ожидает создания главного окна.
* Повторный фоновый запуск уже работающего плеера не открывает его вкладку и не переводит фокус на GMIB.
* Исправлена ошибка `Unknown Viz Error` при первом показе или переключении вывода плагина на Windows. Готовность экрана больше не зависит от снятия картинки через GPU: после загрузки страницы и готовности плеера выдерживается пауза 500 мс на всех платформах. Прежний вывод остаётся видимым до окончания паузы.

## [5.7.1](https://github.com/sarakusha/gmib/compare/v5.7.0...v5.7.1) (2026-10-30)

### Features

* Управление плагинами удалённого GMIB через авторизованное подключение: просмотр, установка, обновление, включение, отключение, удаление и открытие настроек. Запросы к пульту плагина проходят через защищённый прокси; локальные маршруты не открываются напрямую в сеть. ([e12fc69](https://github.com/sarakusha/gmib/commit/e12fc693afbf3c4fa72c0885c81db0a87be2c62c))
* Plugin API 1.2: список плееров, запуск и показ рекламы, остановка и скрытие с отдельным разрешением `player.control`. Управление экранами использует `output.control`. Новые возможности удалённого управления доступны на хостах начиная с GMIB 5.7.1; опубликованные плагины API 1.0 и 1.1 продолжают работать. ([e12fc69](https://github.com/sarakusha/gmib/commit/e12fc693afbf3c4fa72c0885c81db0a87be2c62c))
* Согласованное переключение экрана и плееров через `output.applyLayout`: прежнее изображение остаётся впереди до готовности нового экрана и первого кадра рекламы. После готовности выдерживается пауза 250 мс на всех платформах. Главное окно GMIB не активируется. ([5bf31d1](https://github.com/sarakusha/gmib/commit/5bf31d17))

### Bug Fixes

* Стабилизирован порядок окон вывода на macOS с учётом `zIndex`: фокусировка других окон не меняет взаимное расположение экранов. ([c3f33f0](https://github.com/sarakusha/gmib/commit/c3f33f01389f50b303c604454fa7f0a39b7bc107))
* Исправлен прозрачный или пустой вывод плагина после запуска: экраны восстанавливаются после регистрации маршрутов плагинов. При ошибке загрузки окно скрывается, состояние сообщает об ошибке, повторный показ заново загружает страницу. Отложенная попытка загрузки не возвращает уже отключённый экран. ([db2127c](https://github.com/sarakusha/gmib/commit/db2127c9))
* При переключении экрана старый вывод сохраняется до готовности нового, чтобы не открывать рабочий стол. При ошибке или истечении 8 секунд ожидания кадра плеера прежнее состояние восстанавливается по возможности; при неудачном восстановлении сохраняется подготовленное изображение и выводится ошибка. ([5bf31d1](https://github.com/sarakusha/gmib/commit/5bf31d17))
* Общая команда видимости имеет приоритет над незавершённым переключением и его откатом. Удалённый ранее выбранный плеер больше не мешает переключиться на другой вывод; изменения аргументов после вызова API не обходят проверку разрешений. ([5bf31d1](https://github.com/sarakusha/gmib/commit/5bf31d17))

## [5.7.0](https://github.com/sarakusha/gmib/compare/v5.6.10...v5.7.0) (2026-10-29)

### Bug Fixes

* preserve playback events across process clock skew ([2c7e716](https://github.com/sarakusha/gmib/commit/2c7e71647cbe54d7c881dea0c347632736bf7557))

## [5.6.10](https://github.com/sarakusha/gmib/compare/v5.6.9...v5.6.10) (2026-10-28)

### Features

* import and export player configurations ([2772798](https://github.com/sarakusha/gmib/commit/27727984ea90312ca9c09c48b9cee8edd3b7bb0e))

### Bug Fixes

* disable main-process log IPC broadcasting ([527aef6](https://github.com/sarakusha/gmib/commit/527aef6fc9ec84a91688af1878eca4d104ac873e))
* prevent first-run database errors from blocking kiosk restart ([38a570c](https://github.com/sarakusha/gmib/commit/38a570c5f3f812ccf40e3536de292a3b7d1147f4))
* reload remote license after reauthentication ([26648b5](https://github.com/sarakusha/gmib/commit/26648b508ff6a9ea7db05162919084939bc9a87e))
## [5.6.9](https://github.com/sarakusha/gmib/compare/v5.6.8...v5.6.9) (2026-10-21)

### Bug Fixes

* grant kiosk plugdev access to all USB devices ([32b13dd](https://github.com/sarakusha/gmib/commit/32b13dd46f74316e2f433d267a61e9e054591cf3))
* report OS product versions in license metadata ([b717d6a](https://github.com/sarakusha/gmib/commit/b717d6a36d2e9d9564456fa3b926588108975328))
* restore NovaStar device list after reconnect ([46eb5d3](https://github.com/sarakusha/gmib/commit/46eb5d393514dee39ace11446d9ed5fe2832ad82))
* stage kiosk launcher during ISO installation ([c9b8c98](https://github.com/sarakusha/gmib/commit/c9b8c984caaa4d87f430f8c3e22f7eec31d50a99))
* wait for remote login secret before authenticated requests ([59881d0](https://github.com/sarakusha/gmib/commit/59881d021c4378794f7fae84adba772b085aa6db))
## [5.6.8](https://github.com/sarakusha/gmib/compare/v5.6.7...v5.6.8) (2026-10-19)

### Bug Fixes

* preserve offline runtime and reconnect NiBUS sessions ([b4badf5](https://github.com/sarakusha/gmib/commit/b4badf5030b072d97d453a47d9431ce3246c288f))
* use NiBUS 6.0.9 for reliable offline connections ([c7702e3](https://github.com/sarakusha/gmib/commit/c7702e31b5baa53715d4b9614f23dbc436b3d937))
## [5.6.7](https://github.com/sarakusha/gmib/compare/v5.6.6...v5.6.7) (2026-10-12)

### Bug Fixes

* Preserve kiosk mode during AppImage updates and restart supervised sessions without leaving old child processes.
* Use the installed machine ID for kiosk VPN enrollment instead of non-unique OEM DMI identifiers.

### Features

* Apply the timezone selected with the VPN enrollment code, defaulting to Europe/Moscow.
* Support separately named installer revisions when rebuilding an ISO with the same GMIB version.

## [5.6.6](https://github.com/sarakusha/gmib/compare/v5.6.5...v5.6.6) (2026-10-11)

### Features

* default statistics to today and remember relative periods ([f4d468b](https://github.com/sarakusha/gmib/commit/f4d468b40a31ec0a22e5a74cb5276cf61381745f))

### Bug Fixes

* preload healthy repeated media safely ([f01f889](https://github.com/sarakusha/gmib/commit/f01f889d6169f94e6e1f38562615b6173a74d1c7))
* restore previously selected window tab ([dd8ee53](https://github.com/sarakusha/gmib/commit/dd8ee534a2e9b22cc40a1d9eda49f2359695298b))
* simplify playback history and avoid duplicate ranges ([c11b85c](https://github.com/sarakusha/gmib/commit/c11b85c2a5004dacd835bfb84c20d28e6833f5d6))

### Performance Improvements

* batch playback statistics writes ([51469f9](https://github.com/sarakusha/gmib/commit/51469f971b382b83fd26c1872e1f9b1ad37b2fa8))
* reuse playback statistics query results ([63bdb17](https://github.com/sarakusha/gmib/commit/63bdb17bd9d9bed467a3f30a037e906e10ac782c))
* simplify playback time accounting and isolate statistics reads ([bc1cea0](https://github.com/sarakusha/gmib/commit/bc1cea04602304f07c7ee9c3efca318e1dc619fc))
## [5.6.5](https://github.com/sarakusha/gmib/compare/v5.6.4...v5.6.5) (2026-10-09)

### Features

* store and calculate playback statistics in SQLite ([df75e71](https://github.com/sarakusha/gmib/commit/df75e71460c269354f896445e98b41e97f401b41))
## [5.6.4](https://github.com/sarakusha/gmib/compare/v5.6.3...v5.6.4) (2026-10-09)

### Bug Fixes

* accept native display identifiers in playback logs ([87ac43d](https://github.com/sarakusha/gmib/commit/87ac43df15cdde3f21918bc4016e9168928b7f90))
* preserve playback statistics across tab switches ([b49f0ff](https://github.com/sarakusha/gmib/commit/b49f0ff264ea558e80de455fdcfc3a4cad1983d4))
* show connection progress and debounce heartbeat dimming ([4bcfd11](https://github.com/sarakusha/gmib/commit/4bcfd11378f4338aab364582dc4f0743eb6c4b75))
* stabilize remote screen preview connections ([2eda00c](https://github.com/sarakusha/gmib/commit/2eda00c1c16f65d4c0ce1fab95144c4e304ddfe7))
## [5.6.3](https://github.com/sarakusha/gmib/compare/v5.6.2...v5.6.3) (2026-10-09)

### Features

* account for output health in playback statistics ([ee5f24e](https://github.com/sarakusha/gmib/commit/ee5f24ee1e0ed6a28f26c8583e7dc2b8bcad1e0f))
* add playback statistics reports and history ([6177f65](https://github.com/sarakusha/gmib/commit/6177f6532051b18d9f4f367f8bf03718827e28f2))
* record detailed playback lifecycle and active intervals ([77dfa21](https://github.com/sarakusha/gmib/commit/77dfa2121742c3bf6bb76b510f1a81f742b66cce))
* record playback output health evidence ([65e0b6b](https://github.com/sarakusha/gmib/commit/65e0b6b67962bce1691023c32f32f6f06b0cf576))

### Bug Fixes

* balance remote preview resolution and framerate ([14eba3a](https://github.com/sarakusha/gmib/commit/14eba3aeb65d2cf7267f43b8fa2e2fa442731427))
* gate remote playback features by host version ([7a46c76](https://github.com/sarakusha/gmib/commit/7a46c76f34b2e8d4343aa0d289d183a233d62bc0))
* prevent false playback failures and retry temporary quarantine ([2c2fd80](https://github.com/sarakusha/gmib/commit/2c2fd80a276f3d452fba9dec135d7fddcf732d3c))
* serialize Electron dev startup and restarts ([4841c9d](https://github.com/sarakusha/gmib/commit/4841c9ddd5b66725ac0a519029608191a247519c))
* stop scheduler before closing database ([6e53a10](https://github.com/sarakusha/gmib/commit/6e53a10520365915bbc91540c38c7a1f205beabc))
## [5.6.1](https://github.com/sarakusha/gmib/compare/v5.6.0...v5.6.1) (2026-09-21)

### Features

* compact playback event logs ([d8168f0](https://github.com/sarakusha/gmib/commit/d8168f0c1f8e849ec15960f8e4d659d758963942))
* show current playback log path ([264350f](https://github.com/sarakusha/gmib/commit/264350f600727882b5c5faf18a7279c0d3d073ea))

### Bug Fixes

* allow long management API requests ([4c021e5](https://github.com/sarakusha/gmib/commit/4c021e58c16db75c39c311c7a54d53ba6c61230b))
* block unsupported Windows updates ([0dccabc](https://github.com/sarakusha/gmib/commit/0dccabc9a95e10ec70f2fcaa9be967097b24dcaf))
* **ci:** normalize generated context bridge paths ([ddfae38](https://github.com/sarakusha/gmib/commit/ddfae381d85cf5132b0bdbac799dccac17b00536))
* isolate player renderer recovery from shared processes ([a8482fd](https://github.com/sarakusha/gmib/commit/a8482fd185f9f9681276499b80d7dac8a2bd3c9a))
* monitor output presentation and recover stalled windows ([90057bd](https://github.com/sarakusha/gmib/commit/90057bdb4449d3a39e0db56cee91d528a7baee1a))
* preserve stopped outputs and bound shader health overhead ([4ee8654](https://github.com/sarakusha/gmib/commit/4ee86542b8958b05a832b24ab255f434c316fb4d))
* reconcile output window placement and visibility intent ([ea2f79a](https://github.com/sarakusha/gmib/commit/ea2f79aeb9a41e13b9d7e6b42965119612a02272))
* supervise player output and verify scheduled playback ([a887d3e](https://github.com/sarakusha/gmib/commit/a887d3eba365a9fda165554396f5ee97ce0bdb17))
## [5.6.0](https://github.com/sarakusha/gmib/compare/v5.5.0...v5.6.0) (2026-09-18)

### Features

* add idempotent Ansible management example ([241a3cf](https://github.com/sarakusha/gmib/commit/241a3cf72014b79ae78e95e7ad344b4f54b91cc2))
* add idempotent resource helper ([f047b00](https://github.com/sarakusha/gmib/commit/f047b00bbabb91dcb80cabb1662c7a1d1b965a93))
* add managed hosts API ([c8e7c8c](https://github.com/sarakusha/gmib/commit/c8e7c8c423d63af3d84b220aa29f260a51088e25))
* add management settings router ([f41ef60](https://github.com/sarakusha/gmib/commit/f41ef609597f35bd89f0d00c4caeada7e0ad70c9))
* add noninteractive plugin lifecycle API ([83e6ecc](https://github.com/sarakusha/gmib/commit/83e6ecc5b9334c178da61d5242ffc94ed9dd4003))
* add saved host inventory sync helper ([1b0182b](https://github.com/sarakusha/gmib/commit/1b0182b63208bf71e3d1a2832ccc2dfed87fcc4e))
* add standalone GMIB API helper ([83f7285](https://github.com/sarakusha/gmib/commit/83f72859f077c5ab00ea6c0ac66ed10a62ce1181))
* edit Taurus NCP DATA group order ([928c5f6](https://github.com/sarakusha/gmib/commit/928c5f627f87757be0cfc8e940e9fa9f6914ddf0))
* load Taurus calibration from LED modules ([9f26532](https://github.com/sarakusha/gmib/commit/9f26532f31d9abff07f0ef3596348411be4fe41a))
* log playback events and preserve recovery timing ([d476204](https://github.com/sarakusha/gmib/commit/d476204d2dc7bcc8c3ae2b63f4a78eec0e3e7d3f))
* manage Taurus display source ([6e84d4f](https://github.com/sarakusha/gmib/commit/6e84d4f0061046aefc0636f000555458adfbdadd))
* mount management settings API ([6e2087d](https://github.com/sarakusha/gmib/commit/6e2087d3a21f0f9127ddbc8118de7f93a7f866dd))
* **plugins:** add LED output controls and typed NiBUS scoreboard API ([8cc947c](https://github.com/sarakusha/gmib/commit/8cc947ccb88d9e8063c5a93f5d867d72b0755626))
* **plugins:** add SQLite services and optional dependencies ([99cf600](https://github.com/sarakusha/gmib/commit/99cf600694a11aadf784c51fa034cc2d2ca2f24e))
* select all Taurus calibration cards ([a74f5c9](https://github.com/sarakusha/gmib/commit/a74f5c98f8115b6c5f770f3c34119d15a28a56d0))
* show blocking progress for Taurus operations ([1fd4c81](https://github.com/sarakusha/gmib/commit/1fd4c813e22687f7f38c9485bc412ea98f57b7d9))
* show playback failures in media lists ([89151bf](https://github.com/sarakusha/gmib/commit/89151bfd9ae80b0796abfe9b8e611dd8518e2945))

### Bug Fixes

* add runtime recovery controls ([6a2eaac](https://github.com/sarakusha/gmib/commit/6a2eaac63ec638ebd480222264d2e650b11e5410))
* align feature availability ([6a84867](https://github.com/sarakusha/gmib/commit/6a8486795d04af9508d039be24c8a36a6df390b8))
* align remote session details ([220758f](https://github.com/sarakusha/gmib/commit/220758f3c13c173db76b0fad169553102b7f62ce))
* align remote session lifecycle ([800cc1f](https://github.com/sarakusha/gmib/commit/800cc1f759ca2ded85027acf80c76ec02100a1d0))
* align Taurus NCP DATA routing editor ([f125d4c](https://github.com/sarakusha/gmib/commit/f125d4c5b3908082fdd932665253284d1d58a4b1))
* align verified session presentation ([1998133](https://github.com/sarakusha/gmib/commit/199813374c85f08ffac2c24e3f4014a44d109fa2))
* apply Taurus NCP with NovaLCT semantics ([50d23c0](https://github.com/sarakusha/gmib/commit/50d23c0db473844f580f5cf23ebd129510020a4b))
* complete activation consistently ([921a665](https://github.com/sarakusha/gmib/commit/921a665c6d27d80082b6b0517305e491c7e467cb))
* constrain persisted server state ([8fe741f](https://github.com/sarakusha/gmib/commit/8fe741f61c5adf85a07bc2d622677540e0a9baab))
* correct lifecycle OpenAPI response and auth semantics ([77cdb87](https://github.com/sarakusha/gmib/commit/77cdb87d90477c9b18d1005974bb6f25c069fefd))
* defer optional device discovery ([4f98c41](https://github.com/sarakusha/gmib/commit/4f98c41e515a67862261a9f881e32d554e60bc79))
* derive local runtime presentation ([0eab538](https://github.com/sarakusha/gmib/commit/0eab538036378e338c578ed184218467d8df0f1c))
* gate working transport startup ([e283b11](https://github.com/sarakusha/gmib/commit/e283b1177c5dc068cddb43ddfbe10f0a826113ba))
* harden SRP authentication lifecycle ([f074c89](https://github.com/sarakusha/gmib/commit/f074c89c517b9ea4722e1f1642686140f0e2686e))
* ignore proxied GMIB authentication challenges ([3a7a6e9](https://github.com/sarakusha/gmib/commit/3a7a6e9ac4645cb6a3dfd2592278287dd27eedad))
* keep link-local NovaStar devices local ([0306279](https://github.com/sarakusha/gmib/commit/030627936dccb0cf646307f99f4eb232a15da303))
* keep playback alive and quarantine repeatedly failing media ([b59ae21](https://github.com/sarakusha/gmib/commit/b59ae21bb204536b051c733509ceabd429206c50))
* **kiosk:** allow AppImage self-updates ([174e5dd](https://github.com/sarakusha/gmib/commit/174e5ddef013d044593ebe115bd6b0e0821d5100))
* **kiosk:** keep Cage running without HDMI ([9217133](https://github.com/sarakusha/gmib/commit/9217133c3f904f6e2f204b9dab5315ae7a083766))
* **kiosk:** use only physical Cage outputs ([79c5c32](https://github.com/sarakusha/gmib/commit/79c5c323a4760986cde0690457c52a907bf29452))
* limit renderer configuration access ([7146e0f](https://github.com/sarakusha/gmib/commit/7146e0fcc53ccd26b5ed77293b93de74da8a86ae))
* persist manually set Taurus brightness ([403209f](https://github.com/sarakusha/gmib/commit/403209fd552dd6d996cd72dd19dfe27e40d130a9))
* **plugins:** complete API 1.1 UI and optional dependency ordering ([ae1536d](https://github.com/sarakusha/gmib/commit/ae1536d5d77e01189138606d493aefd2a1017324))
* prefer newer GMIB as NovaStar master ([7159cc2](https://github.com/sarakusha/gmib/commit/7159cc2c85ad98b0b531ca14fc0acb085f6decc8))
* preserve local runtime settings ([95b7d5a](https://github.com/sarakusha/gmib/commit/95b7d5a3946064ec7745b1cca54b146f16413a81))
* preserve playback attempt context across playlist switches ([e55258c](https://github.com/sarakusha/gmib/commit/e55258cb02c22e374256575985708c70cb8817da))
* preserve remote transport routing ([0307687](https://github.com/sarakusha/gmib/commit/03076872cb11032065b762d32069bfc4341f209c))
* preserve Taurus NCP session state ([25263c0](https://github.com/sarakusha/gmib/commit/25263c05b50ef15e9a9563c4a6766bb1a18c7ada))
* refresh stored runtime state ([72d4fd0](https://github.com/sarakusha/gmib/commit/72d4fd08f3cf0d413117cfc7e8826c13c6aad298))
* remove offline Taurus devices after discovery ([9696a08](https://github.com/sarakusha/gmib/commit/9696a08d242fafcd5bc3b8a892c53e849916f7af))
* rerun all device discovery ([3e56a3f](https://github.com/sarakusha/gmib/commit/3e56a3fa8923464eea3fa439f87da09a7721af9b))
* reset management curves to schema defaults ([9aa0cb5](https://github.com/sarakusha/gmib/commit/9aa0cb5e17954e385a07ddc9305c3d63a7d97139))
* run GMIB automation on the inventory controller ([4517ac1](https://github.com/sarakusha/gmib/commit/4517ac197969387fb4711f042aec4a009b6c80d6))
* run management CLIs through checkout symlinks ([df37ec0](https://github.com/sarakusha/gmib/commit/df37ec042793f4ded240c0ff9bce2c67e7784efe))
* secure authenticated plugin routes ([9a81530](https://github.com/sarakusha/gmib/commit/9a81530b2cad17868bfb5ef2e008aa1557ccdabf))
* sequence runtime initialization ([fb1a3fa](https://github.com/sarakusha/gmib/commit/fb1a3fab9698c105781ebf7a1555923a4a683530))
* stabilize session retry ([f9ae5fb](https://github.com/sarakusha/gmib/commit/f9ae5fb2a0322b99ef8a5097ec0733b1f5c58245))
* surface inactive runtime state ([40fb8a4](https://github.com/sarakusha/gmib/commit/40fb8a427ea2c7aa529c1ec440c1d5e5bff035c3))
* surface runtime recovery window ([d5bdf9a](https://github.com/sarakusha/gmib/commit/d5bdf9ad96fb8b03acd2b1e22b0d310ddf3a7c08))
* type telemetry module callbacks ([6994f80](https://github.com/sarakusha/gmib/commit/6994f800d1fa599fae45082936bcea69982cd042))
* validate resource mutations before write ([9aff4cf](https://github.com/sarakusha/gmib/commit/9aff4cfce138e11ed451b8c7e962b798be9eb185))
* validate runtime state boundaries ([7e6863e](https://github.com/sarakusha/gmib/commit/7e6863eb65a7fecdb9bf5dcbea92650e0a0d582c))
## [5.5.0](https://github.com/sarakusha/gmib/compare/v5.4.4...v5.5.0) (2026-09-11)

### Features

* add guarded Taurus receiving-card firmware updates ([7c0b438](https://github.com/sarakusha/gmib/commit/7c0b43897c424ca9d0374777e5611227a33d66b2))
* add Taurus receiving-card telemetry ([eb525b1](https://github.com/sarakusha/gmib/commit/eb525b127016c6a371289272e419b4f2bb4822fb))
* configure Taurus screens from NovaLCT files ([e420898](https://github.com/sarakusha/gmib/commit/e42089840c6ec50b7eb40aa4f3275f6c332efa82))
* hide warnings ([5a9befd](https://github.com/sarakusha/gmib/commit/5a9befd9e99928604d04d3fbdacf820e5be6d015))
* show Taurus receiving-card firmware progress ([457e865](https://github.com/sarakusha/gmib/commit/457e8657e65daf94841fbbe643e83052c829b537))
* support NovaStar Taurus players over RNDIS ([a00d711](https://github.com/sarakusha/gmib/commit/a00d7110a4ad33c0ed64ffd1ae8ec449097f43fa))
* support shortened Taurus serial bindings ([122a458](https://github.com/sarakusha/gmib/commit/122a4585eeba8a27c872a0cfb15e727e13e43ae5))

### Bug Fixes

* align telemetry card labels with NCP targets ([43d386c](https://github.com/sarakusha/gmib/commit/43d386c5bc3773d8e6e92b98e0e78a2a552ea0e1))
* compare Taurus topology by physical mapping ([9c42717](https://github.com/sarakusha/gmib/commit/9c427179c361fb7286b1624700ac0b0da3c343db))
* constrain long filenames in file selectors ([04ac20b](https://github.com/sarakusha/gmib/commit/04ac20b52457a6f68810d8aac90ce5cdae84ce8c))
* keep Taurus connection alive more frequently ([56d99db](https://github.com/sarakusha/gmib/commit/56d99dbcba6d10e21a84fd45eba36a7df6f83cd0))
* keep Taurus UI stable while reconnecting ([3563fc2](https://github.com/sarakusha/gmib/commit/3563fc28abd9d57687f6001ea4005875e3730429))
* preserve selected NovaStar device on NiBUS disconnect ([70d577c](https://github.com/sarakusha/gmib/commit/70d577cffc4265e91f79cdb9526b19c67fea35a1))
* preserve Taurus brightness input repeat and keep focused ([2723ee8](https://github.com/sarakusha/gmib/commit/2723ee8170b0eccd08ce957e33390725ca194d18))
* reconnect Taurus when control socket closes ([30538c1](https://github.com/sarakusha/gmib/commit/30538c1bd866d61452e9824d33a147234e60e659))
* recover stalled player playback ([b2d5d43](https://github.com/sarakusha/gmib/commit/b2d5d43e4f190c8c5ca4dc9b4a626d18d3bdac63))
* retain selected Taurus configuration files ([1037b01](https://github.com/sarakusha/gmib/commit/1037b0138b1eba12bd1ca29e99b766be16ccc516))
* verify Taurus topology after write timeout ([c22e2cb](https://github.com/sarakusha/gmib/commit/c22e2cbd28facbaf0e5135c3379e170745f25fa8))
## [5.4.4](https://github.com/sarakusha/gmib/compare/v5.4.3...v5.4.4) (2026-09-08)

### Bug Fixes

* include AppImage block map size in update metadata ([bd262b9](https://github.com/sarakusha/gmib/commit/bd262b971cda78eabab41c76c34c520ca33ac305))
* retry light sensor discovery and back off SARP detection ([d98e3e1](https://github.com/sarakusha/gmib/commit/d98e3e129c716309c67a26edd810575352514348))
## [5.4.3](https://github.com/sarakusha/gmib/compare/v5.4.2...v5.4.3) (2026-09-08)

### Features

* automate server kiosk image builds ([17e5ec9](https://github.com/sarakusha/gmib/commit/17e5ec93bcd4e115e12c1cdaf6c98080cbdb1875))
* publish kiosk images locally on server ([cf0592b](https://github.com/sarakusha/gmib/commit/cf0592bdc1bb5f4cce269ada708e28888805c44f))

### Bug Fixes

* include Ubuntu version in kiosk manifests ([87eb87f](https://github.com/sarakusha/gmib/commit/87eb87fd2623ba410a6fa774336fd2fff71742ba))
* restore all autoplay players on startup ([87a808a](https://github.com/sarakusha/gmib/commit/87a808a306485baf0900ad08eea431bb0affe8b0))
## [5.4.2](https://github.com/sarakusha/gmib/compare/v5.4.1...v5.4.2) (2026-09-08)

### Features

* add Cage kiosk service installer ([1be7276](https://github.com/sarakusha/gmib/commit/1be7276689c67f0a0cde41921de5cce948ad333e))
* add experimental Linux kiosk mode ([ea21983](https://github.com/sarakusha/gmib/commit/ea21983220678c22ea258f5cbb479b64719693f7))
* add kiosk autoinstall image tooling ([a9dfc42](https://github.com/sarakusha/gmib/commit/a9dfc4215d5d901245c049fed3022bfff7d57777))
* clean up kiosk boot and VPN enrollment ([abaa724](https://github.com/sarakusha/gmib/commit/abaa7248a974a5867b85f0b2fbd09534e20d17d6))
* install system ffmpeg in kiosk image ([e24dadd](https://github.com/sarakusha/gmib/commit/e24dadd565e506283713053d0bb84e888aac2ff9))
* retain latest appliance images ([d4aabb8](https://github.com/sarakusha/gmib/commit/d4aabb8a8426c97a403e71ad9c20fc13e127a8ec))
* version and publish kiosk images ([d78e26a](https://github.com/sarakusha/gmib/commit/d78e26a2778b96da97b937a5ae55edcc5c4951a3))

### Bug Fixes

* allow rotating TLS certificates for enrollment ([1128c18](https://github.com/sarakusha/gmib/commit/1128c187b105e0d76796f44f7c599d698d9a92d0))
* install Electron runtime for kiosk ([5375531](https://github.com/sarakusha/gmib/commit/5375531d3aedeca9e54e009b3527409bd959dc15))
* install Russian locale for kiosk SSH ([940943f](https://github.com/sarakusha/gmib/commit/940943f88555c7cc0de58c96df42cbddcd6865da))
* make autoinstall ISO builder portable ([0e14c25](https://github.com/sarakusha/gmib/commit/0e14c25985c5ad40dde6d6e6966f3295936e4318))
* prevent overlapping kiosk VPN routes ([67f7694](https://github.com/sarakusha/gmib/commit/67f76944b0e07bdd756b781a4e85cd3b433e1461))
* select kiosk install disk by policy ([90e1db2](https://github.com/sarakusha/gmib/commit/90e1db2bbf8c7c75e24174038a5d3be6e1087d74))
* show enrollment code input ([a2179e7](https://github.com/sarakusha/gmib/commit/a2179e746179881f62ac0ad6b3eca463c05eee92))
* support portable ISO checksum validation ([10c2bf6](https://github.com/sarakusha/gmib/commit/10c2bf6601f1c0482b26a6ed7d88b6890d4b2800))
* terminate provisioning cleanly ([97b10c6](https://github.com/sarakusha/gmib/commit/97b10c61d65f8fb0de9aabf44f127e78ece4c562))
## [5.4.1](https://github.com/sarakusha/gmib/compare/v5.4.0...v5.4.1) (2026-08-17)

### Features

* перенос в меню Вид ([6229862](https://github.com/sarakusha/gmib/commit/622986214b71075dce50c5a25684ad4d8dc51931))
* add player output visibility toggle ([2bb9af5](https://github.com/sarakusha/gmib/commit/2bb9af522a22116ffd1cb06087777366dc52b58e))

### Bug Fixes

* avoid macOS output visibility shortcut conflict ([ddd0acd](https://github.com/sarakusha/gmib/commit/ddd0acd104125e476eb199664e3d17419907a35b))
* preserve application menu after closing player ([849483f](https://github.com/sarakusha/gmib/commit/849483f3d6dd79d03b6add4977a21f9d6460d95d))
* recover stalled remote player preview ([d374042](https://github.com/sarakusha/gmib/commit/d3740425526bdfafd15bb166539462a1a184cc74))
* relaunch X11 ([5150426](https://github.com/sarakusha/gmib/commit/51504265e088b836c0a7ec2909ed6b483935ba19))
* restore autobrightness chart defaults ([6c1be58](https://github.com/sarakusha/gmib/commit/6c1be581d0e649082d9703ae986fb104ecb84a3e))
* restore Highcharts v12 palette ([0b7503b](https://github.com/sarakusha/gmib/commit/0b7503ba7b82d179d761ee5da75b7de36468bfa8))
* use raw GitHub plugin catalog ([330083b](https://github.com/sarakusha/gmib/commit/330083b5dbb62352b292145f74f0f0c1e866b2ea))
## [5.4.0](https://github.com/sarakusha/gmib/compare/v5.3.7...v5.4.0) (2026-08-12)

### Features

* add Linux X11 exact window placement mode ([02c9e27](https://github.com/sarakusha/gmib/commit/02c9e270d8bb445094063ffe636f3f42a83a03bb))

### Bug Fixes

* advertise Bonjour services on all macOS interfaces ([b0c0b33](https://github.com/sarakusha/gmib/commit/b0c0b33de1173ba2bcd7c57c688151ada76cd3e9))
* enable Linux WebCodecs software fallback with manual toggle ([bc1437a](https://github.com/sarakusha/gmib/commit/bc1437a790835cdbc0a42f3ea1463f78ee2779d3))
* harden mDNS discovery and firewall guidance ([8d2b605](https://github.com/sarakusha/gmib/commit/8d2b60586fadc41919eb4493df06d236a7c03a79))
## [5.3.7](https://github.com/sarakusha/gmib/compare/v5.3.6...v5.3.7) (2026-08-11)

### Bug Fixes

* replace bonjour-hap with bonjour-service ([4cf2472](https://github.com/sarakusha/gmib/commit/4cf247262b6c02ee8b7f54efba6a43b46f68297e))
## [5.3.6](https://github.com/sarakusha/gmib/compare/v5.3.5...v5.3.6) (2026-08-11)

### Bug Fixes

* use system Bonjour for discovery on Windows ([c1f0d60](https://github.com/sarakusha/gmib/commit/c1f0d6024d91c2053a8a99e291f58021360dcdc8))
## [5.3.5](https://github.com/sarakusha/gmib/compare/v5.3.4...v5.3.5) (2026-08-11)

### Bug Fixes

* use a single mDNS responder for discovery ([e07235a](https://github.com/sarakusha/gmib/commit/e07235ae6154e1e1f30cd8c3f79975f5762b4b67))
## [5.3.4](https://github.com/sarakusha/gmib/compare/v5.3.3...v5.3.4) (2026-08-11)

### Bug Fixes

* guide Windows mDNS firewall setup ([2ddaf64](https://github.com/sarakusha/gmib/commit/2ddaf64e71e19b2b0b656e679cfe0aae714bff49))
## [5.3.3](https://github.com/sarakusha/gmib/compare/v5.3.2...v5.3.3) (2026-08-11)

### Bug Fixes

* share Windows mDNS browser socket ([29c27f1](https://github.com/sarakusha/gmib/commit/29c27f103a6bc40b9e607a754d50077ff2a5341e))
## [5.3.2](https://github.com/sarakusha/gmib/compare/v5.3.1...v5.3.2) (2026-08-11)

### Bug Fixes

* deduplicate external NovaStar detection ([d5ec40d](https://github.com/sarakusha/gmib/commit/d5ec40dffd4920c701301e892136ae203eda30c8))
* install published nibus packages for release ([4d57ee1](https://github.com/sarakusha/gmib/commit/4d57ee1c54f1e7eb3768c393163fe05026632cd0))
* restore outputs after display reconnect ([58ddc69](https://github.com/sarakusha/gmib/commit/58ddc69dff9e1441b7b73021340a5dbd05516486))
* use unique DNS-SD identities for local services ([ec714d4](https://github.com/sarakusha/gmib/commit/ec714d4dccc22eb0dc3de04bd78cacb29fbf2689))
## [5.3.1](https://github.com/sarakusha/gmib/compare/v5.3.0...v5.3.1) (2026-08-11)

### Bug Fixes

* hide empty tabbed window after closing player ([be1b4b8](https://github.com/sarakusha/gmib/commit/be1b4b8e5fc9e51596a8671d8aa34652e562f2c4))
* preserve incumbent Novastar master ([676e2bd](https://github.com/sarakusha/gmib/commit/676e2bdd843383b2eae727db30654594870013ca))
* stop Novastar discovery after master handoff ([9562dee](https://github.com/sarakusha/gmib/commit/9562dee6ab1505aea9edc7e62c34353b404aef01))
* suppress duplicate serviceUp logs ([61fbcaa](https://github.com/sarakusha/gmib/commit/61fbcaa460bcb634cdf1b7c4e371aca7089a2e8c))
## [5.3.0](https://github.com/sarakusha/gmib/compare/v5.2.0...v5.3.0) (2026-08-05)

### Features

* add adjustable background opacity to yoshka esh ([b64622c](https://github.com/sarakusha/gmib/commit/b64622ca60d8c683738c316e9021109f9bbeb4b0))
* add adjustable text shadow to yoshka esh ([912df80](https://github.com/sarakusha/gmib/commit/912df8042d151ff75d5afa9e1a120f93d63ff48b))
* **plugins:** add official plugin catalog ([8372fb5](https://github.com/sarakusha/gmib/commit/8372fb54131f04f9e0090955c397a31a07ee09b3))
* **plugins:** add shader screensavers example ([eec59c6](https://github.com/sarakusha/gmib/commit/eec59c65b2f00a942b45baa105ad0031472822c3))
* **plugins:** collapse official catalog by default ([471e000](https://github.com/sarakusha/gmib/commit/471e0001f179f3f2f731f7e7b50697508bc1641c))
* refine Yoshka Esh parking controls and branding ([969eb91](https://github.com/sarakusha/gmib/commit/969eb9179218768b7ba853a4de4c411c2e12291a))
* unify schedulers with seconds and priorities ([ee35c0b](https://github.com/sarakusha/gmib/commit/ee35c0bfd05370de694180fd5ebbe3acd5c75a53))

### Bug Fixes

* preserve output z-index on window creation ([0312c05](https://github.com/sarakusha/gmib/commit/0312c0557e572b7e893d52f32f26fb2763c9ffdb))
* serialize test output loads ([fe24f32](https://github.com/sarakusha/gmib/commit/fe24f32b33038b2bd8fbe1f2b4c39df53eca2b1b))
* suppress NiBUS sends during shutdown ([f96c096](https://github.com/sarakusha/gmib/commit/f96c096e8b92cd52d4d5420bda4dc4eda1691403))
* unify output layer parameter as zIndex ([5d207f6](https://github.com/sarakusha/gmib/commit/5d207f6efa4c0d6699c2668802a0f1c86cc07fb3))
* wait for active database queries during shutdown ([34dc5b0](https://github.com/sarakusha/gmib/commit/34dc5b05efc0d3427452dda760aca2bbc29ccac1))
## [5.2.0](https://github.com/sarakusha/gmib/compare/v5.1.4...v5.2.0) (2026-07-31)


### Features

* add installable plugin system ([f656642](https://github.com/sarakusha/gmib/commit/f6566423715597ab89416ca051514a7b7157cd2b))


### Bug Fixes

* **parking:** letter-spacing ([7874f3d](https://github.com/sarakusha/gmib/commit/7874f3ddb22b60d3746f1a985222de88517354c3))
* reduce Novastar discovery log noise ([aa67022](https://github.com/sarakusha/gmib/commit/aa67022e1296674650107cb8b45c6a8e01fd5e1d))

## [5.1.4](https://github.com/sarakusha/gmib/compare/v5.1.3...v5.1.4) (2026-07-28)


### Features

* update @novastar/screen ([4cf0ca2](https://github.com/sarakusha/gmib/commit/4cf0ca29aa321662260b9c116cc8ffe6ee6be858))


### Bug Fixes

* force sqlite3 node-gyp rebuild on linux ([6a5b2d9](https://github.com/sarakusha/gmib/commit/6a5b2d9e2c6fec855df2d0b4f363b17965d7310a))
* resolve sqlite3 bundled node-gyp ([3ca1d5b](https://github.com/sarakusha/gmib/commit/3ca1d5bfbf2dcbb836a4af1f74c52f4bc3808be9))
* restore licensed Novastar device discovery ([7de53e7](https://github.com/sarakusha/gmib/commit/7de53e7686e736eab0e8ac226aa5d1e964dce354))
* stabilize remote player preview stream ([59dc19a](https://github.com/sarakusha/gmib/commit/59dc19a854cf747690dd1e6aa525c557a4e3d43a))
* trigger licensed auto updates from server flag ([eafb4ea](https://github.com/sarakusha/gmib/commit/eafb4ea49cd46c16edf60336ed25539f39b4412e))

## [5.1.3](https://github.com/sarakusha/gmib/compare/v5.1.2...v5.1.3) (2026-07-07)


### Bug Fixes

* rebuild sqlite3 for linux releases ([1fef892](https://github.com/sarakusha/gmib/commit/1fef8923e3b7e06b1e7d2cb81a839cd52e80ccd8))

## [5.1.2](https://github.com/sarakusha/gmib/compare/v5.1.1...v5.1.2) (2026-07-07)


### Bug Fixes

* build linux x64 release on Ubuntu 22.04 ([f8c1457](https://github.com/sarakusha/gmib/commit/f8c145780fe95fb0f28146a61dbc8c52cb13e624))

## [5.1.1](https://github.com/sarakusha/gmib/compare/v5.1.0...v5.1.1) (2026-07-03)


### Bug Fixes

* allow long remote media uploads ([86337c2](https://github.com/sarakusha/gmib/commit/86337c2d4b5b870f432a5823f18727a9f397873f))
* allow six hour media uploads ([c54ff09](https://github.com/sarakusha/gmib/commit/c54ff0984bde52a7fa789aa61fd158b9f1fabbb9))
* correct Windows player output fullscreen sizing ([5307795](https://github.com/sarakusha/gmib/commit/5307795aa77df0458cc8f3e444aab3ae5bac1646))
* detect stopped remote player from tab state ([422ba40](https://github.com/sarakusha/gmib/commit/422ba405becf5c6f18d71a3ed7b6282e10af0765))
* extend HTTP request timeout for media uploads ([b54efbc](https://github.com/sarakusha/gmib/commit/b54efbc7331c327d7e6048b4a4f01175561a1529))
* gate remote output close by capability ([2dd5547](https://github.com/sarakusha/gmib/commit/2dd55471e4ce48acf591ecdaf87a5c0c5f3de6b8))
* handle stopped remote player close ([c80aa6f](https://github.com/sarakusha/gmib/commit/c80aa6fd30d2beb82ccab31e0af4565f615fce27))
* keep app open while tabs remain ([a94b312](https://github.com/sarakusha/gmib/commit/a94b3122c57bb7c21e14d91a9703694dbc88674c))
* keep player output cursor hidden ([09e6806](https://github.com/sarakusha/gmib/commit/09e680672df1b2141b4aa9a3ed8ac9af0555bf22))
* let output windows hide cursor ([2d46a81](https://github.com/sarakusha/gmib/commit/2d46a8183ef50d3441ee28c50122170b8e9b08b3))
* reduce decoder log noise ([f399bae](https://github.com/sarakusha/gmib/commit/f399bae281d9828fca1c3e3ec15ca7b8cb1002cf))
* refresh output window z-order on Windows ([0835ae1](https://github.com/sarakusha/gmib/commit/0835ae1f688335520119af4f1d4241e296dde4f5))
* reopen player output after external close ([b79b3e9](https://github.com/sarakusha/gmib/commit/b79b3e9949d36f5cfcadc6450821182bc8d29e5b))
* sign remote media uploads without multipart body ([b8b3b62](https://github.com/sarakusha/gmib/commit/b8b3b62f0be517335ba09e396a63c513b35a151f))

## [5.1.0](https://github.com/sarakusha/gmib/compare/v5.0.0...v5.1.0) (2026-07-02)


### Features

* add gmib scheduler ([ee717e6](https://github.com/sarakusha/gmib/commit/ee717e6e4eacf8eede6b5c9dba175e0eab044d70))
* add output window z-index setting ([28c76eb](https://github.com/sarakusha/gmib/commit/28c76eb0ea4f27e92195ce5c1c44d0e4d73f1788))
* add scheduled player output show action ([23a9c36](https://github.com/sarakusha/gmib/commit/23a9c36f917d4ac515d2d9692ecc8d750307c77d))
* add transparency setting for test outputs ([71122fa](https://github.com/sarakusha/gmib/commit/71122fa9fa0728e98ab45161fdd95a3859525e50))
* add transparent clock test output ([8f31030](https://github.com/sarakusha/gmib/commit/8f31030507b2c15583cb008d4b7a8472952c897d))
* add z-index and fullscreen settings for test outputs ([c0ecea9](https://github.com/sarakusha/gmib/commit/c0ecea97d36cd7ed808d6ce5c55cf8394f6f8373))


### Bug Fixes

* cache discovered GMIB hosts for menu ([a63484e](https://github.com/sarakusha/gmib/commit/a63484ee1ddd23310e2c0f6fc7671c4fc743d128))
* gate remote output layout features by version ([9d51c75](https://github.com/sarakusha/gmib/commit/9d51c75ac469d9dfc9e38725d2a9fb96ee868bc2))
* gate remote player features by version ([ef646d3](https://github.com/sarakusha/gmib/commit/ef646d3b6fbf0b3172554d6378084fd606bbf382))
* keep output window z-order on click ([d673318](https://github.com/sarakusha/gmib/commit/d673318fdc262e9f34744a0ca553c36c45fc034c))
* preserve screen autobrightness factor ([a268a17](https://github.com/sarakusha/gmib/commit/a268a17e95de4e4b8be39873851955105bbe5a76))
* remove inactive window dimming ([1d92e8e](https://github.com/sarakusha/gmib/commit/1d92e8ee644df97a06f35d0f56034052cdbe9d01))
* **seek:** показать слайдер, но запретить перемотку ([2ccc16a](https://github.com/sarakusha/gmib/commit/2ccc16a2d2eb3e46d2e7891adc6469a2347149d4))
* sign remote requests with query params ([be98c64](https://github.com/sarakusha/gmib/commit/be98c643c08460bdb1ce3bf22b654ed09fe8659f))
* stabilize gmib master discovery over mdns ([6b7f284](https://github.com/sarakusha/gmib/commit/6b7f2842d48fb30ce9c2b81d81fabb46a167c0cc))

## [5.0.0](https://github.com/sarakusha/gmib/compare/v4.12.0...v5.0.0) (2026-06-30)


### Features

* время без секунд ([d2f4522](https://github.com/sarakusha/gmib/commit/d2f452271dbb2649075f308705f12d136a9127c1))
* уменьшен рпзмер диалога ([83e6082](https://github.com/sarakusha/gmib/commit/83e6082047c88db7e63eb95209052e1e8f8ba8bf))
* add more output shader presets ([bb5b57a](https://github.com/sarakusha/gmib/commit/bb5b57a5d63d28e41c53fbeb0f91f8768506562e))
* add player scheduler tab ([6b8cbcc](https://github.com/sarakusha/gmib/commit/6b8cbcc9d116f49fdd419de11c3dc0fe8e0ed6f6))
* add shader support for player output mappings ([e10a88c](https://github.com/sarakusha/gmib/commit/e10a88c4af6d08966c609d9f369c6f29bc0fa162))
* persist and run player scheduler in main process ([ca07273](https://github.com/sarakusha/gmib/commit/ca072732e41fc91e6a0537782ef4c345e1062130))
* run scheduler jobs manually ([4e2a79e](https://github.com/sarakusha/gmib/commit/4e2a79ec0c82c6b24d769dfea0bb0d3636b4c690))
* support shader output sizing for object fit ([0ca0df8](https://github.com/sarakusha/gmib/commit/0ca0df808301346ae4a0a38675fdb47046b32520))
* wire PiP seek controls to media session ([f078c5c](https://github.com/sarakusha/gmib/commit/f078c5c7b03ee8009be62659e67de28d67177823))


### Bug Fixes

* clear player playlist references via entity adapter ([c6ca963](https://github.com/sarakusha/gmib/commit/c6ca963388403e476d4cf63f9dd2e678d547e124))
* execute scheduled player actions through runtime IPC ([468ad1a](https://github.com/sarakusha/gmib/commit/468ad1a1c2a7c9c6d12b5c32e759324d74747b34))
* preserve hidden gmib tab on macOS activation ([b011688](https://github.com/sarakusha/gmib/commit/b01168896e3fb8b5caa5b0682f646e8e0caa0c5c))
* respect output area bounds for shader rendering ([521aea3](https://github.com/sarakusha/gmib/commit/521aea3bc81b115d4e1535e2b0362db544e01aef))
* restart playlist from beginning when scheduler loads it ([ac5d2a5](https://github.com/sarakusha/gmib/commit/ac5d2a542947fe74232aa4fbb7e47a2b9f0b6f0c))
* show weekday month names in scheduler editor ([e9146a4](https://github.com/sarakusha/gmib/commit/e9146a40277b4a0b9f5405b18c2ed767c58fba88))
* stabilize scheduler cron accordion borders ([72d6362](https://github.com/sarakusha/gmib/commit/72d63627245c7a60161ab8c7ef7a184f24a4a35a))
* start playback on next action ([dd14aab](https://github.com/sarakusha/gmib/commit/dd14aab392f585cfefae595a2ed6c60565f16f68))
* sync player controls after scheduled actions ([8f01b78](https://github.com/sarakusha/gmib/commit/8f01b78382d8f37b13a9e3ba8e9a1331ee6246f4))

## [4.12.0](https://github.com/sarakusha/gmib/compare/v4.11.2...v4.12.0) (2026-06-29)


### Features

* add playback seeking from progress slider ([758d184](https://github.com/sarakusha/gmib/commit/758d18412f1e50b3ca6ab89c026a6116168ded62))
* show media upload progress and allow canceling uploads ([5ec241b](https://github.com/sarakusha/gmib/commit/5ec241bceb597d9dddaf7cca7a635bc1952aaf37))


### Bug Fixes

* include source context in decoder logs ([d4b9a1f](https://github.com/sarakusha/gmib/commit/d4b9a1f8cc64f4c0388ae00c21cd5e4eb24fc687))
* prevent progress jitter during seek ([1171305](https://github.com/sarakusha/gmib/commit/1171305b7f6f21d0fefaf47ab8bb5ba5667d0cf7))
* recover decoder playback after frame errors ([fb84b60](https://github.com/sarakusha/gmib/commit/fb84b608c65fa30f7a009cbc4e89b6df3b17e252))
* recover playback after decoder source errors ([395208b](https://github.com/sarakusha/gmib/commit/395208bd152e0f61d347dd85c571ab34f798887a))
* reset player position on stop and single-track next ([25baf4e](https://github.com/sarakusha/gmib/commit/25baf4e9c4809d99f84255d814bade18a05beadc))
* restore media item delete icon hover visibility ([ed912ed](https://github.com/sarakusha/gmib/commit/ed912edc194e1e404c2766668f53ae0450c32e82))

## [4.11.2](https://github.com/sarakusha/gmib/compare/v4.11.1...v4.11.2) (2026-06-26)


### Bug Fixes

* separate progress updates by playback engine ([9860be0](https://github.com/sarakusha/gmib/commit/9860be05532723ed2e31690337e845700f10b86e))

## [4.11.1](https://github.com/sarakusha/gmib/compare/v4.11.0...v4.11.1) (2026-06-25)


### Features

* add per-player object-fit selection for output windows ([d03fe1f](https://github.com/sarakusha/gmib/commit/d03fe1fd10e3e8d0fc80ef85f7f274fe9b1d4ac7))
* hide restored local gmib in player-only mode ([688964c](https://github.com/sarakusha/gmib/commit/688964c2c317bbd9131c1c3fbe6c1fe6966cb003))
* indicate hidden output in previews ([309fa00](https://github.com/sarakusha/gmib/commit/309fa00d28ba4d0448f25978a8083663c28e82ef))
* sync player preview object-fit with first mapping ([7081a69](https://github.com/sarakusha/gmib/commit/7081a69d7e6501d7732bc4d72079191255e57d36))


### Bug Fixes

* avoid USB hotplug crash on app shutdown ([6663c4f](https://github.com/sarakusha/gmib/commit/6663c4fe22168a7ccbf9671672fa3b61289f6882))
* hide main gmib instead of closing it ([1bfdc6b](https://github.com/sarakusha/gmib/commit/1bfdc6b898a9ef1066e4b08ff40028a3241d452d))

## [4.11.0](https://github.com/sarakusha/gmib/compare/v4.10.5...v4.11.0) (2026-06-25)


### Features

* добавлен движок воспроизведения 'capture' ([283aa56](https://github.com/sarakusha/gmib/commit/283aa566ab937d0c13c24c3c995c2c6c35409edb))


### Bug Fixes

* prevent packaged app using dev server ([dd488ed](https://github.com/sarakusha/gmib/commit/dd488ed1daa56c5ae84065aecb9831172c91267d))
* rebuild before packaging app ([24fad87](https://github.com/sarakusha/gmib/commit/24fad8713b57f3976fd5dc81631d79580345e9b4))

## [4.10.5](https://github.com/sarakusha/gmib/compare/v4.10.4...v4.10.5) (2026-06-05)


### Bug Fixes

* preserve novastar serial paths ([ec06ce4](https://github.com/sarakusha/gmib/commit/ec06ce48491d91ddeabcd2c4cfef7f6af30c3789))
* route novastar proxy requests through api path ([86e4f8b](https://github.com/sarakusha/gmib/commit/86e4f8bcfa0252c1e68a6fb784455b5528522be7))

## [4.10.4](https://github.com/sarakusha/gmib/compare/v4.10.3...v4.10.4) (2026-06-05)


### Bug Fixes

* дожидаемся закрытия nibus перед выходом ([64cb377](https://github.com/sarakusha/gmib/commit/64cb3774ab599784333907a187c04775d327c580))
* пердотвращение повторного особождения ресурсов ([17d9e04](https://github.com/sarakusha/gmib/commit/17d9e04fe7fa6a346b711f5063d8722367d31fc1))
* avoid false security log for tab navigation ([cb0d57f](https://github.com/sarakusha/gmib/commit/cb0d57fcfbc4c8e35e22aa0c8c18d227ca95dd6f))

## [4.10.3](https://github.com/sarakusha/gmib/compare/v4.10.2...v4.10.3) (2026-06-03)


### Bug Fixes

* инструменты разработчика ([1f4de9c](https://github.com/sarakusha/gmib/commit/1f4de9cf82881388ad53c8f58ae0a7ace9e1e52c))
* исправлена сборка под vite ([3941995](https://github.com/sarakusha/gmib/commit/3941995ee36a1aac1e56ad3275cd0bfd4051ce45))
* обновление @mui/x-tree-view ([18ffa89](https://github.com/sarakusha/gmib/commit/18ffa8951a49cc054b91a36960f585e3dd0c75eb))
* build native artifacts on matching runners ([5994ab0](https://github.com/sarakusha/gmib/commit/5994ab01c103eed9971350bfcbd9f03857d7785d))
* generate release update metadata after arch builds ([f2bbcd5](https://github.com/sarakusha/gmib/commit/f2bbcd5b00742ff5ad4d39fe36e9c005823305e0))
* make postinstall resilient in CI ([f08a8cc](https://github.com/sarakusha/gmib/commit/f08a8cc3ee3b9d27ba1e47dbe3b2ba747516f5fc))
* normalize electron builder arch in sqlite check ([80419e3](https://github.com/sarakusha/gmib/commit/80419e3b0a40bca950daf1118a9ed535f53eba01))
* rebuild sqlite3 in packaged app ([8af0d36](https://github.com/sarakusha/gmib/commit/8af0d36d6ca1bd9d02841025d405e89635b2fc7c))

## [4.10.2](https://github.com/sarakusha/gmib/compare/v4.10.1...v4.10.2) (2026-05-28)


### Features

* время в виде HH:MM без секунд ([bfc1a92](https://github.com/sarakusha/gmib/commit/bfc1a92549412e9b8baca04c85b766cfbc5ad081))
* генерация .env из секретов перед сборкой ([ce0fd79](https://github.com/sarakusha/gmib/commit/ce0fd795ee220ed8833d416345d97c9f0ac4a1c6))
* изменили цвет шкалы освещенности ([ccf5423](https://github.com/sarakusha/gmib/commit/ccf54239cd685fe336ecf3f0cb0bdd1b914b0880))
* логирование ошибок ([0d01390](https://github.com/sarakusha/gmib/commit/0d0139010517907af14d3b78b3d7c86aac43ad00))
* одинаковое меню для всех вкладок ([747fbb7](https://github.com/sarakusha/gmib/commit/747fbb7561e7cf4a7b529b599e6f1c3b72dce225))
* сериализация ошибок ([1b0d3fd](https://github.com/sarakusha/gmib/commit/1b0d3fd7778e54e459274c3a46c16c72f9d43f26))
* скрол для табов ([5b1f1c9](https://github.com/sarakusha/gmib/commit/5b1f1c9b051e28e3616593c58433a85beaba9a7e))
* убран нижний бордер в табе ([cca72b1](https://github.com/sarakusha/gmib/commit/cca72b1bf89b75b27c33bf0dcf980bae040e7e5e))
* улучшен вид формы с параметрами ([3e1edc6](https://github.com/sarakusha/gmib/commit/3e1edc628e235a917240b6c74590c1c333016416))
* add open tabs to window menu ([cc7c9e6](https://github.com/sarakusha/gmib/commit/cc7c9e6e90bb7c95a8dba31f5ee5cb7813f42ecd))
* add tab switching shortcuts ([79d6a2f](https://github.com/sarakusha/gmib/commit/79d6a2f2078ebb6245f74090a081e6e88c7d30ae))
* add time-based autobrightness controls ([78aca88](https://github.com/sarakusha/gmib/commit/78aca88e9e01f82c4898cc6e8c26c9598ce55bba))
* bounded ReadableStream-очередь. ([db062e4](https://github.com/sarakusha/gmib/commit/db062e4da1ae277c17086c00907b467271df7514))
* group gmib and player windows into tabs ([ca02fba](https://github.com/sarakusha/gmib/commit/ca02fba2b4d9cb527a7c07aafc030d6db96e7b84))
* upgrade file-type ([82060bf](https://github.com/sarakusha/gmib/commit/82060bf67d5e0f0cbf0604a75ea8c605a59afea4))


### Bug Fixes

* <button> cannot be a descendant of <button>. ([d71ba2b](https://github.com/sarakusha/gmib/commit/d71ba2bcc423143b262eb0fd23ccd6d1d3a4cda9))
* вернули DevTools для активной вкладки ([2edbddc](https://github.com/sarakusha/gmib/commit/2edbddccbe1e5d68c02a6a46ccbc85cba37c83d4))
* задаем timezone для графика ([3a530ec](https://github.com/sarakusha/gmib/commit/3a530ec26451aeede56bb570a64b8a150aaea5bc))
* замена абсолютных путей на относительные ([01e470d](https://github.com/sarakusha/gmib/commit/01e470dce22846d8edb9c2ac530803cd4c01fb67))
* не передавлась версия при сборке ([653ebcb](https://github.com/sarakusha/gmib/commit/653ebcb36c86c2442a828b02205ead515b89133b))
* обновление меню при открытии вкладки ([3b47eb3](https://github.com/sarakusha/gmib/commit/3b47eb32a2660dac708bd70955b838bc74d88544))
* откат до версии vite@8.0.13, не работал рендерер ([b2829d8](https://github.com/sarakusha/gmib/commit/b2829d8421053d2c905b2706608eeec0e8d9d573))
* avoid duplicate active tab in window menu ([017775e](https://github.com/sarakusha/gmib/commit/017775e1a91208308ef930730d40aac52e4c64bb))
* Cannot find module '@sarakusha/ebml' ([977f408](https://github.com/sarakusha/gmib/commit/977f40861097aef7c37b929594e42676e9648271))
* configure video output windows ([a20ccfa](https://github.com/sarakusha/gmib/commit/a20ccfae8734f818aa9d3d7c516463f1a414cfb3))
* fade-in ([e5ae05a](https://github.com/sarakusha/gmib/commit/e5ae05a41fc6c56c0c4113f1a9474dcc1a02629d))
* hide cursor on video output ([faa415f](https://github.com/sarakusha/gmib/commit/faa415fee3fd12bcbebffeb9548c4c62625a03da))
* http:, а не file: url ([56dcca1](https://github.com/sarakusha/gmib/commit/56dcca1609e37646daf3607636f0bdf8b6467426))
* pass text field input props through slots ([2ea52d5](https://github.com/sarakusha/gmib/commit/2ea52d522bdc44b20a412fc020b46eba26e602f0))
* preserve macos window menu actions ([06eb9dc](https://github.com/sarakusha/gmib/commit/06eb9dc6a73480add2697ca86353ebbc5d594de0))
* serialize release build steps ([4570b31](https://github.com/sarakusha/gmib/commit/4570b313f0b99de66fdcc34bd7382c312a9a9254))
* sync tab menu and close behavior ([4f7930d](https://github.com/sarakusha/gmib/commit/4f7930dd42df0eac4237de39b406ef94079989dd))

## [4.10.1](https://github.com/sarakusha/gmib/compare/v4.10.0...v4.10.1) (2026-05-22)


### Features

* вывод log в одну строку ([ff0dbf0](https://github.com/sarakusha/gmib/commit/ff0dbf0942046f2ce38b4ddccfad6a4774828112))
* обновленный novastar ([aefd6e1](https://github.com/sarakusha/gmib/commit/aefd6e171219edda60bbf6ba55c6d619e6f34bcb))


### Bug Fixes

* исправлены пути для ссылок на локальные файлы ([69acd9d](https://github.com/sarakusha/gmib/commit/69acd9da47c348752495efe98bda6f32d86e7dc9))
* при нечетеной высоте или ширине картинки конвертация не проходила ([f658e72](https://github.com/sarakusha/gmib/commit/f658e72e939e83225e8edbd08e32e0745483b761))
* Maximum update depth exceeded ([5ceecf7](https://github.com/sarakusha/gmib/commit/5ceecf7f46399fdad140dae944f3c52e1155e8b4))
* type ([75811ed](https://github.com/sarakusha/gmib/commit/75811ed4907e7f41a0e3ca91f6e801ad72fb7acc))

## [4.10.0](https://github.com/sarakusha/gmib/compare/v4.9.2...v4.10.0) (2026-01-30)


### Features

* add video test for screen ([87aed96](https://github.com/sarakusha/gmib/commit/87aed96d4cb7fdd973d7d329ba252641788c7e4c))
* remove debounce on update ([a5a6b64](https://github.com/sarakusha/gmib/commit/a5a6b6482925705548bfe9c4da38e19e02095d22))


### Bug Fixes

* include port in address ([9e36218](https://github.com/sarakusha/gmib/commit/9e36218f94fef928a89e0c7f2368f455872a52d3))
* type ([99b07be](https://github.com/sarakusha/gmib/commit/99b07be7e1695976a68cdc35e45d681066920d89))

## [4.9.2](https://github.com/sarakusha/gmib/compare/v4.9.1...v4.9.2) (2025-05-07)


### Bug Fixes

* && => & ([bfb1a71](https://github.com/sarakusha/gmib/commit/bfb1a710779aa2dccb88fbb0b0d9763d88e2444c))

## [4.9.1](https://github.com/sarakusha/gmib/compare/v4.9.0...v4.9.1) (2025-05-06)


### Features

* улучшен вид режим работы от крутилки ([ccfb4bc](https://github.com/sarakusha/gmib/commit/ccfb4bcd9c2f0e83a231add369db3f949554561d))
* debounce readRGBV после WriteBrightness ([bcf477f](https://github.com/sarakusha/gmib/commit/bcf477f371a3b9a55c109aaed3184876f862968e))

## [4.9.0](https://github.com/sarakusha/gmib/compare/v4.8.14...v4.9.0) (2025-04-28)


### Features

* регулировка яркости с помощью крутилки ([118ae10](https://github.com/sarakusha/gmib/commit/118ae1088a496ab5ba718074581bd819b127968c))

## [4.8.14](https://github.com/sarakusha/gmib/compare/v4.8.13...v4.8.14) (2025-04-10)


### Bug Fixes

* плеер не успевал получить авторизацию ([3679179](https://github.com/sarakusha/gmib/commit/36791795d387503206405cef2c216297f0ca0e66))

## [4.8.13](https://github.com/sarakusha/gmib/compare/v4.8.12...v4.8.13) (2025-04-09)


### Features

* можно сделать плеер не alwaysOnTop ([2a3a6fc](https://github.com/sarakusha/gmib/commit/2a3a6fc438fe49e3e429a0a50032b184c6608347))
* Передача события смены ролика в C22 ([4acf1f1](https://github.com/sarakusha/gmib/commit/4acf1f12b68e2ffee188c8deba6f2241dcfa9a2d))
* событие смены текущего медиа при инициализации и переходу к следующему ([9604055](https://github.com/sarakusha/gmib/commit/96040553491e0a4da190401108351c1aaa7a7e51))
* убран фон в тестовых окнах, для прозрачности ([1a0a398](https://github.com/sarakusha/gmib/commit/1a0a398ef50d6cbf66f94fc6f9db326afe8378ee))

## [4.8.12](https://github.com/sarakusha/gmib/compare/v4.8.11...v4.8.12) (2025-03-25)


### Bug Fixes

* запаздывание при смене яркости экрана ([a4fb812](https://github.com/sarakusha/gmib/commit/a4fb812f0f0261e633a664c27097fb75096611d7))

## [4.8.11](https://github.com/sarakusha/gmib/compare/v4.8.10...v4.8.11) (2025-03-21)


### Features

* ускоренный начальный поиск novastar ([b86e6f6](https://github.com/sarakusha/gmib/commit/b86e6f6bdc69f9e3aa2b6541037d744b4cb7ca8d))


### Bug Fixes

* не управлялась яркость вывод/экран на novastar ([393add5](https://github.com/sarakusha/gmib/commit/393add5aa2ed549f0c45477588ed3f631711560c))

## [4.8.10](https://github.com/sarakusha/gmib/compare/v4.8.8...v4.8.10) (2025-03-12)


### Features

* вывод и копирование mediaId ([a8a4e77](https://github.com/sarakusha/gmib/commit/a8a4e77bf4e9fa79834b0958151ef829e8e905a9))
* добавлен mediaId в setCurrentPlaylistItem ([9c2e4ff](https://github.com/sarakusha/gmib/commit/9c2e4ffdd918e68e9b922ba2e950dd2223daa8b4))
* добавлен mediaId в setCurrentPlaylistItem ([7d6025a](https://github.com/sarakusha/gmib/commit/7d6025a29cf4a12913ab8190a8f347374bcdb33f))
* передача состояния на c22 ([ce07e95](https://github.com/sarakusha/gmib/commit/ce07e953df8597081f80e5236f2ccd1d6d569d6b))
* переход на electron-log@5 ([ea4085a](https://github.com/sarakusha/gmib/commit/ea4085ac382b5221dad02fa12ce8146704edbb29))


### Bug Fixes

* не отслеживались переключения состояния плеера ([723fcf6](https://github.com/sarakusha/gmib/commit/723fcf6c67c90242a3cb174b5dbaa725d7201e9e))
* ошибка при отключении c22 ([8cebfa4](https://github.com/sarakusha/gmib/commit/8cebfa4543891c1d93d4422f1d8a0271aa745ebc))

## [4.8.9](https://github.com/sarakusha/gmib/compare/v4.8.8...v4.8.9) (2025-03-11)


### Features

* вывод и копирование mediaId ([caca35d](https://github.com/sarakusha/gmib/commit/caca35d6338d3541a5fcc6dd7ec67ff725ff8dc1))
* добавлен mediaId в setCurrentPlaylistItem ([7f83742](https://github.com/sarakusha/gmib/commit/7f83742ceecf40f0374f59d12ee57d3d8f6be234))
* передача состояния на c22 ([ac6645f](https://github.com/sarakusha/gmib/commit/ac6645f601551b97179e0abdc406584fac2e9c3d))
* переход на electron-log@5 ([fbc5c4b](https://github.com/sarakusha/gmib/commit/fbc5c4b04116c729315adecf793888d852c27d36))


### Bug Fixes

* не отслеживались переключения состояния плеера ([ff31b91](https://github.com/sarakusha/gmib/commit/ff31b918d02ca8e6dc435afd2054957cee5555b3))

## [4.8.8](https://github.com/sarakusha/gmib/compare/v4.8.7...v4.8.8) (2024-10-29)


### Features

* upgrade novastar lib ([c5d246e](https://github.com/sarakusha/gmib/commit/c5d246e8dc7d7b7077213de4a933300c5f82664c))


### Bug Fixes

* minimize event ([28bde28](https://github.com/sarakusha/gmib/commit/28bde28a4e10739cbb3e385771814d1722e6b1b9))

## [4.8.7](https://github.com/sarakusha/gmib/compare/v4.8.6...v4.8.7) (2024-08-12)


### Features

* обновлены permissions ([9d74a50](https://github.com/sarakusha/gmib/commit/9d74a50294cde5419e955c62d9928eca8b0e2675))


### Bug Fixes

* удаленное подключение ([a469fb0](https://github.com/sarakusha/gmib/commit/a469fb0c29abd6bc9d362f37cd9fa7afa9e127aa))
* удаленное поключение ([6ac62a0](https://github.com/sarakusha/gmib/commit/6ac62a0d0077c5c26569fe4a259ceb45d1e13c08))

## [4.8.6](https://github.com/sarakusha/gmib/compare/v4.8.5-demo...v4.8.6) (2024-08-10)


### Features

* параметры прозрачность и фулскрин ([7fe08ef](https://github.com/sarakusha/gmib/commit/7fe08efa8889b3bcb4541c748bbb4f2a59a4631f))


### Bug Fixes

* изображения не конверировались в видео ([b4dfe67](https://github.com/sarakusha/gmib/commit/b4dfe678953a9b55b5ef8cacc85780c6806da965))
* сброс авторизации ([870a5c3](https://github.com/sarakusha/gmib/commit/870a5c33a90220b77f5749dd3d07abd4e9fe18d1))

## [4.8.5](https://github.com/sarakusha/gmib/compare/v4.8.4...v4.8.5) (2024-01-19)

## [4.8.4](https://github.com/sarakusha/gmib/compare/v4.8.3...v4.8.4) (2024-01-19)


### Features

* запрет автопереключения таба ([eebc3cb](https://github.com/sarakusha/gmib/commit/eebc3cbde9448609f34001473f759424c5b93631))
* свернутые параметры экрана ([d6fa684](https://github.com/sarakusha/gmib/commit/d6fa68444edf5638c9714f0af2159517edaab67d))
* force quit ([0dc167e](https://github.com/sarakusha/gmib/commit/0dc167e1ba590b2ba6c175fcfdfd492c37c75496))


### Bug Fixes

* запрос пароля ([8dadd2e](https://github.com/sarakusha/gmib/commit/8dadd2e07b692c4c16f1ecd9727fe09a3daf3993))
* не обновлялся активный тест ([e097884](https://github.com/sarakusha/gmib/commit/e097884ac0cc24c90d4f0b678bf0c27dd69cc54e))
* опечатка ([b41a8ec](https://github.com/sarakusha/gmib/commit/b41a8ec1963eebb89c8782ebc15155c11a8bfc63))
* отключена сортировка при вводе хоста ([aaa0ef8](https://github.com/sarakusha/gmib/commit/aaa0ef88624205b731f7fac9771d1b7ece380e58))
* перестает стучаться ([7ae0672](https://github.com/sarakusha/gmib/commit/7ae0672aec03fec3802931b1584e1ec89318a455))
* пустой тест при старте ([0c77351](https://github.com/sarakusha/gmib/commit/0c77351afc8891565ed97efc8042cece4b44bb75))
* сохранялось уже удаленное окно ([c2b6b2c](https://github.com/sarakusha/gmib/commit/c2b6b2c749edc0f4b34b256020eefe897be4e245))

## [4.8.3](https://github.com/sarakusha/gmib/compare/v4.8.3-demo...v4.8.3) (2023-12-22)


### Features

* автообновление screens, pages ([d2127bf](https://github.com/sarakusha/gmib/commit/d2127bfcb82d3dced57c6f12f3d71825db3a9938))
* скрытый плеер при удаленном подключении ([db197e9](https://github.com/sarakusha/gmib/commit/db197e9de52defd5c5c2a61bbe16b0d5502fefb5))
* сортировка хостов по имени ([d2eae44](https://github.com/sarakusha/gmib/commit/d2eae44895b2f17cfa2bfab2e991d75052d428d5))


### Bug Fixes

* обращение к не готовой БД ([7bc9b82](https://github.com/sarakusha/gmib/commit/7bc9b82aeda48edf4e44dcad5d72b9f87a2e75c6))
* плейлист из одного ролика ([d58d7d6](https://github.com/sarakusha/gmib/commit/d58d7d69c72aa096e84dd312f244a1b61f8982c2))
* повторный запрос WebRTC ([3b85243](https://github.com/sarakusha/gmib/commit/3b852433bcee62d35bc4cbe971986d2c8add9fa3))
* сообщение отправлялось закрытому окну ([83c934d](https://github.com/sarakusha/gmib/commit/83c934d1412f1ea4ff6fd99a9fb84d04116f6f87))

## [4.8.2](https://github.com/sarakusha/gmib/compare/v4.8.1...v4.8.2) (2023-12-13)


### Features

* автопоиск датчиков на удаленных системах ([7fbd87c](https://github.com/sarakusha/gmib/commit/7fbd87c3b5cb09ff3620cee79cb38123a2089350))
* затемнение окон без фокуса ([2f2cef6](https://github.com/sarakusha/gmib/commit/2f2cef675c58df26e4be50d972b55eb61d28fe58))
* изменена логика закрытия/скрытия окон ([40cc97c](https://github.com/sarakusha/gmib/commit/40cc97c62dbed092537f6893874cd77dda735778))
* не затемняет последнее активное окно ([f57bda7](https://github.com/sarakusha/gmib/commit/f57bda7b9ad10eaba57cc4248adf55b41fc55006))
* убрано ограничение битрейта WebRTC ([0f56aed](https://github.com/sarakusha/gmib/commit/0f56aed3f3ea7d38aecb8e0d1af1be9dffdfc862))
* удаленная настройка pritunl конфига ([1d8a35a](https://github.com/sarakusha/gmib/commit/1d8a35afbc4a6708b8c368c3c5e294695b1831d7))
* удаленное включение автообновления ([0923072](https://github.com/sarakusha/gmib/commit/0923072d7aa89e820f272baaf43dcd1ada6ecd09))


### Bug Fixes

* валидация URL ([dabca6b](https://github.com/sarakusha/gmib/commit/dabca6b8259a00240ef336eb7226d69cd163ac77))
* вывод ошибки в ячейке ([227adc9](https://github.com/sarakusha/gmib/commit/227adc997b0b17679f53c97301a6d35b47ada6b2))
* инвариант в селекторе ([5fee3e1](https://github.com/sarakusha/gmib/commit/5fee3e10a988e023ac2194688ee7bb1cab46d8ae))
* исправлена логика скрыть/показать все ([9bc56a2](https://github.com/sarakusha/gmib/commit/9bc56a20ced5fe1bb76b9092bc041267d6af7cb7))
* исправлена отмена телеметрии ([9dc0f8c](https://github.com/sarakusha/gmib/commit/9dc0f8c47ab5362a41e5fab2a4f1cd6abf20ed92))
* показать все открывало закрытый тест ([5f6815b](https://github.com/sarakusha/gmib/commit/5f6815b8220344ace14cc2e8f2cbf2aff7e2a593))
* скрытие курсора после смены теста ([e47b42c](https://github.com/sarakusha/gmib/commit/e47b42c422740b93bf8a838f94e1adc62446c352))

## [4.8.1](https://github.com/sarakusha/gmib/compare/v4.8.0...v4.8.1) (2023-12-06)

## [4.8.0](https://github.com/sarakusha/gmib/compare/v4.7.4...v4.8.0) (2023-12-06)


### Features

* автопоиск датчиков ([89f4f7f](https://github.com/sarakusha/gmib/commit/89f4f7f6cbc858712f90a0e71e974c8f5b0e476c))
* обновлена справка ([ae72ba3](https://github.com/sarakusha/gmib/commit/ae72ba356e29748017c9e15bc47ea91ed4f1c4c9))
* обновление http-экрана ([65147df](https://github.com/sarakusha/gmib/commit/65147dfd77278ace0de4e949e505afce8d15aa14))
* перегружена функция createDevice ([b04b81a](https://github.com/sarakusha/gmib/commit/b04b81a81ab35b9017dbc8aeb18062840d0db853))
* подтверждение закрытия плеера ([6641c3c](https://github.com/sarakusha/gmib/commit/6641c3c282eaef0e0366b27d1de1c0925a65a537))
* предпросмотр http-виджета ([f1a2156](https://github.com/sarakusha/gmib/commit/f1a2156bc527bd72eca4c41c9b7ee9fae48c8bf5))
* улучшен диалог http-виджета ([fe4c1b8](https://github.com/sarakusha/gmib/commit/fe4c1b8e0d9ac3351f05b7ad4dd5e5718b25bfa9))

## [4.7.4](https://github.com/sarakusha/gmib/compare/v4.7.3...v4.7.4) (2023-11-24)


### Features

* обновлена справка ([3167b5f](https://github.com/sarakusha/gmib/commit/3167b5fb383bcb3a987b298679fcbd48f39f0b31))
* повторная попытка подключения pritunl ([deee54f](https://github.com/sarakusha/gmib/commit/deee54f2d387cd558ebcf0a5dceb69d9dc58bd25))
* скрыты несколько символов ключа ([e3ac7c2](https://github.com/sarakusha/gmib/commit/e3ac7c24cd9dfc899c8700cfff38a1a98c7c8415))
* сохраняет z-order при показе всех окон ([f4f3257](https://github.com/sarakusha/gmib/commit/f4f32575d2d725e13c78f1e80fad1f85362e5f7d))


### Bug Fixes

* не создавалась копия плейлиста ([3d75a16](https://github.com/sarakusha/gmib/commit/3d75a164883ddf6222f95a2412f7477f562764c9))
* невидимый элемент при перетаскивании ([5f3688e](https://github.com/sarakusha/gmib/commit/5f3688e0d8f9a3c773c4483188099658bdf9117e))

## [4.7.3](https://github.com/sarakusha/gmib/compare/v4.7.2...v4.7.3) (2023-11-22)


### Features

* 25fps ([a2d2c99](https://github.com/sarakusha/gmib/commit/a2d2c992acc696638a22c9a0481a0435ed931657))
* затухание между одинаковыми ([ab9dfb5](https://github.com/sarakusha/gmib/commit/ab9dfb5613ec1ecca2d260c1b57090994146b9aa))
* обновление меню плеер ([3fbec0b](https://github.com/sarakusha/gmib/commit/3fbec0bae32dff62acfacc84cb7b048e8bc2340b))
* обновление плееров ([fdacc43](https://github.com/sarakusha/gmib/commit/fdacc4320201058f41d30b7ce6158a476bad2b29))
* Подробное сообщение об ошибке ([d32491c](https://github.com/sarakusha/gmib/commit/d32491c7371b924d682190b48f046f40c459c5bd))
* текущий плейлист ([ab403b7](https://github.com/sarakusha/gmib/commit/ab403b786d3f41f3c25ea56c8b6ea46d174202c6))


### Bug Fixes

* очистить плеер ([c2dced8](https://github.com/sarakusha/gmib/commit/c2dced8d43ee229504ec31e8a2b50db0e62f2255))
* поля в таблице sensors ([2d8ec32](https://github.com/sarakusha/gmib/commit/2d8ec32bde576848e51dd10c240bd2e9f5860d6f))

## [4.7.2](https://github.com/sarakusha/gmib/compare/v4.7.1...v4.7.2) (2023-11-17)


### Features

* валидность параметров экрана ([8edec12](https://github.com/sarakusha/gmib/commit/8edec1231bc24a60767c707d691729480ded5775))
* история яркости и освещенности ([85e538f](https://github.com/sarakusha/gmib/commit/85e538f4cdf2d121eeba065f80c17fa5ec16a4bd))
* один стиль вкладки свойства ([db11674](https://github.com/sarakusha/gmib/commit/db116746e5fa4068eaaab14a7558fbb17424d1be))


### Bug Fixes

* безусловная перезагрузка теста ([90a5064](https://github.com/sarakusha/gmib/commit/90a5064f54118d69726331063c6c991b09dccb26))
* единицы времени в таблице яркости ([d9fd204](https://github.com/sarakusha/gmib/commit/d9fd20486f14a2adae632ce659fb3bcf2d72c31a))
* ошибка в параметрах promsifyAll ([fa3760d](https://github.com/sarakusha/gmib/commit/fa3760d0d5a03519107d6f467804c1366a5c8f13))
* ошибка при отрисовке react ([816e1f9](https://github.com/sarakusha/gmib/commit/816e1f98c09ef3d1dfde85ca6954740d44dc3fdc))
* сброс состояния после закрытия ([8dd7c6a](https://github.com/sarakusha/gmib/commit/8dd7c6a74341d3d2e9bf20ededb9e0917a94d270))

## [4.7.1](https://github.com/sarakusha/gmib/compare/v4.7.0...v4.7.1) (2023-11-14)


### Features

* корректный рестарт в режиме отладки ([c6def60](https://github.com/sarakusha/gmib/commit/c6def60e37ab20b05c683cdf196dd890e0ed1abb))
* синхронизация по сокету ([d0b7d66](https://github.com/sarakusha/gmib/commit/d0b7d663f52dbd6061c9d795d5650d293ad57bd9))
* ссылка на все версии ([fd1b7f6](https://github.com/sarakusha/gmib/commit/fd1b7f63669c1d39cb98f0ef9e50d1971b0fe9ec))
* playlist.current всегда валидный ([a938c6a](https://github.com/sarakusha/gmib/commit/a938c6a53645f4e88432d5e6dbc14d060c26d23c))
* transmitting duration along with position ([3e698f6](https://github.com/sarakusha/gmib/commit/3e698f6faea7b8c47d416c5bb0ab62733a8a684b))


### Bug Fixes

* валидация пустых строк ([0ecc8ef](https://github.com/sarakusha/gmib/commit/0ecc8ef8d3d5123555127cdce238ebc30037de5e))
* изменение плейлиста ([2216efa](https://github.com/sarakusha/gmib/commit/2216efa48a0eae44701b02ddd362006a04441fb9))
* исправлен режим перезапуска ([4544e32](https://github.com/sarakusha/gmib/commit/4544e327d8ca68b7adeea9c472253f8ab22266bd))
* не сохранялась телеметрия ([b741920](https://github.com/sarakusha/gmib/commit/b741920647f1b6304348517a1b09b964452acdc5))
* некорректная очередность проигрывания ([cfdd8e5](https://github.com/sarakusha/gmib/commit/cfdd8e56464d7d0a6d4de0688d2816dc261371b7))
* первое подключение ([9647353](https://github.com/sarakusha/gmib/commit/9647353aafe88d5be98c7a487079f01e3103b9be))
* пропущен коммит транзакции ([8bc63a0](https://github.com/sarakusha/gmib/commit/8bc63a084c8d1d09ce095173714a210701017359))
* пропущена запятая ([d954e8f](https://github.com/sarakusha/gmib/commit/d954e8f4497f386901ba6ff47af81082611fff14))
* синхронизация плейлиста ([abb3b85](https://github.com/sarakusha/gmib/commit/abb3b851cc1df6b21e68ee3952ae89cd81d90e4c))
* only remote ([6965f64](https://github.com/sarakusha/gmib/commit/6965f64f6233c9896e447d68c674f7fc755d02c6))

## [4.7.0](https://github.com/sarakusha/gmib/compare/v4.6.8...v4.7.0) (2023-10-31)


### Features

* cursor hidden ([3383ee3](https://github.com/sarakusha/gmib/commit/3383ee30567ff5f36d9f2af24de6143abfeecab7))
* high quality for video conversion ([3047c00](https://github.com/sarakusha/gmib/commit/3047c0057b12fa70bed53efb15bcd44143df15c8))
* prevent main window from closing when player is active ([9dbf0c3](https://github.com/sarakusha/gmib/commit/9dbf0c3eb86056c0f9813c833d78ebf034daca8b))


### Bug Fixes

* allow reboots when updating ([8d0cda5](https://github.com/sarakusha/gmib/commit/8d0cda5518239c893887c23720f97634761f603c))
* black screen ([351615a](https://github.com/sarakusha/gmib/commit/351615a2daf845d7a65f12b6d7f218dbc89c1c6e))
* close on error ([fe5ddcc](https://github.com/sarakusha/gmib/commit/fe5ddcc46cd843a3fbbbdb6b822a9bba8674bf11))
* debounced update ([5f5819c](https://github.com/sarakusha/gmib/commit/5f5819cdbbad62a6f7cda4d81f81d85d0f58d6b3))
* empty ip ([5e0dddd](https://github.com/sarakusha/gmib/commit/5e0dddd41844f3ed756e566b821398260b65ab62))
* exit app ([6f90475](https://github.com/sarakusha/gmib/commit/6f904759efd25727df9294df240400ad8f401994))
* gradual loading of content ([e06d489](https://github.com/sarakusha/gmib/commit/e06d4892c8bfa0aef5f651d6ac28036fe90de800))
* invisible cursor for HTML pages ([9cf710f](https://github.com/sarakusha/gmib/commit/9cf710f1d0bf94b9ba8b9c90396c706fe462e8bd))
* missed await ([2234420](https://github.com/sarakusha/gmib/commit/22344208f9c93cb0b37b2229ad0afa5ed7c63697))
* modified an invariant object ([ebcbdaf](https://github.com/sarakusha/gmib/commit/ebcbdafc9f9d4fb35e863a09ee85f003455a4f53))
* update current playlist ([d7eea36](https://github.com/sarakusha/gmib/commit/d7eea36a36c85851a2e0d9f1e15cbd094596042c))
* update player ([789400c](https://github.com/sarakusha/gmib/commit/789400c25aa9dd83a1c0b7e56153fc6f5b4a80d5))

## [4.6.8](https://github.com/sarakusha/gmib/compare/v4.6.7...v4.6.8) (2023-10-25)


### Features

* remote player state ([ef57b45](https://github.com/sarakusha/gmib/commit/ef57b45866155b632c10797d740913ee5c801cf4))
* remote relaunch ([781a637](https://github.com/sarakusha/gmib/commit/781a637ccbe5eafc05af96ef0f40cd18bfb5429d))
* restoring connection with a remote player ([f6c675b](https://github.com/sarakusha/gmib/commit/f6c675b39319b37dc1b412df0151ffefdcb57e48))
* upgrade menu ([ed62376](https://github.com/sarakusha/gmib/commit/ed6237659144438c5030169668bfa5a0dced7902))


### Bug Fixes

* the list of allowed codecs has been reduced ([bcb532c](https://github.com/sarakusha/gmib/commit/bcb532c7d0df0cf21fd6a91f4a2cada8861d43b8))

## [4.6.7](https://github.com/sarakusha/gmib/compare/v4.6.5...v4.6.7) (2023-10-17)


### Features

* added configuration without ffmpeg ([986c6fd](https://github.com/sarakusha/gmib/commit/986c6fd177e2df43f3201245b4489fec0bbc26c9))
* run system ffmpeg if not available ([b009451](https://github.com/sarakusha/gmib/commit/b009451ccabaa6ce49bd310b28b79bea44ac1f8f))


### Bug Fixes

* disable remote knocking ([db416fb](https://github.com/sarakusha/gmib/commit/db416fb2478db723d74dafa7750ca5c0ce06e0f1))
* enable relaunch on clean-exit ([f4dc86b](https://github.com/sarakusha/gmib/commit/f4dc86bdc123a8190aa9e22731fec1c2bce93697))
* relaunch after upgrade pages ([ed41e88](https://github.com/sarakusha/gmib/commit/ed41e88dece0f8460b514ab52f3557054ac2800a))

## [4.6.6](https://github.com/sarakusha/gmib/compare/v4.6.5...v4.6.6) (2023-10-13)


### Bug Fixes

* disable remote knocking ([db416fb](https://github.com/sarakusha/gmib/commit/db416fb2478db723d74dafa7750ca5c0ce06e0f1))
* relaunch after upgrade pages ([ed41e88](https://github.com/sarakusha/gmib/commit/ed41e88dece0f8460b514ab52f3557054ac2800a))

## [4.6.5](https://github.com/sarakusha/gmib/compare/v4.6.4...v4.6.5) (2023-10-10)


### Features

* hide the player menu for remote sessions ([ddd7244](https://github.com/sarakusha/gmib/commit/ddd72441850d91a20ab9bcff7db0b3b7edbac164))
* manually revalidate media ([f417e07](https://github.com/sarakusha/gmib/commit/f417e07f3785c3cb299301ad947c13f054b8b987))
* speed up transcoding at the expense of quality ([7caf77b](https://github.com/sarakusha/gmib/commit/7caf77b3ab6dc36f1cb3a78536fa3dcd17b3eaa4))


### Bug Fixes

* convert video to a supported codec format ([2b42abb](https://github.com/sarakusha/gmib/commit/2b42abbb24073f499ae5a381c7793559c5cd81e8))

## [4.6.4](https://github.com/sarakusha/gmib/compare/v4.6.3...v4.6.4) (2023-10-05)


### Features

* added knocking ([404434e](https://github.com/sarakusha/gmib/commit/404434ea389c66e0f145049855320a859f941f74))

## [4.6.3](https://github.com/sarakusha/gmib/compare/v4.6.2...v4.6.3) (2023-09-22)


### Features

* migrate from sse to websocket ([7843043](https://github.com/sarakusha/gmib/commit/7843043147ba65c0192993b0278afe3511b9e640))

## [4.6.2](https://github.com/sarakusha/gmib/compare/v4.6.1...v4.6.2) (2023-09-22)

## [4.6.1](https://github.com/sarakusha/gmib/compare/v4.6.0...v4.6.1) (2023-09-22)


### Features

* remote start novastar telemetry ([fcbfed0](https://github.com/sarakusha/gmib/commit/fcbfed0ad18ec7c0fcc7da35f633fbb7d5ef6d11))


### Bug Fixes

* unlimited license period ([d32a45c](https://github.com/sarakusha/gmib/commit/d32a45c27c940ebc87beb4650d38ab17eee1fc99))

## [4.6.0](https://github.com/sarakusha/gmib/compare/v4.5.1...v4.6.0) (2023-09-21)


### Features

* migration from previous configuration ([e07a117](https://github.com/sarakusha/gmib/commit/e07a11700c3fbb8df2e9b46956dc56c4d095f392))


### Bug Fixes

* remove depricated page ([0e9bf60](https://github.com/sarakusha/gmib/commit/0e9bf60794792e0ddafd659bbc8844448b2bb227))

## [4.5.1](https://github.com/sarakusha/gmib/compare/v4.5.0...v4.5.1) (2023-09-18)

## [4.5.0](https://github.com/sarakusha/gmib/compare/v4.4.0...v4.5.0) (2023-09-15)


### Features

* added pritunl-client support ([81ee78b](https://github.com/sarakusha/gmib/commit/81ee78b5dbd3b00deec54abeb7ed965674fe2fcb))
* added remote hostname ([92d05f2](https://github.com/sarakusha/gmib/commit/92d05f2d55991eb63fd1e322994449a1bf072619))


### Bug Fixes

* announce fixed ([dfa9662](https://github.com/sarakusha/gmib/commit/dfa966223107052870a52468034e7244828e2d20))
* fixed remote connection to novastar ([6133340](https://github.com/sarakusha/gmib/commit/6133340f9d1e789f70680ec7e0b77fa55eaf2a01))

## [4.4.0](https://github.com/sarakusha/gmib/compare/v4.2.1...v4.4.0) (2023-08-29)


### Features

* added licensing ([0b0f6ca](https://github.com/sarakusha/gmib/commit/0b0f6ca79291b46b2494ba05308900a79bc13884))
* shows the current version for remote sessions ([5387a2f](https://github.com/sarakusha/gmib/commit/5387a2fa12068e18d5d3364a12f3051542f9946d))
* transferring pages from a configuration file to a database ([5fcd01f](https://github.com/sarakusha/gmib/commit/5fcd01f8c3ffd3be4b1d51288b5a2ab8c4d6bde0))


### Bug Fixes

* API call error handling ([ed2c93e](https://github.com/sarakusha/gmib/commit/ed2c93e85ebdcea44dcd087b0b94d103bb9abe73))
* bug fix ([b03414a](https://github.com/sarakusha/gmib/commit/b03414aa995302a927b3bc2af2d8fadd051c5ebb))

## [4.2.1](https://github.com/sarakusha/gmib/compare/v4.2.0...v4.2.1) (2023-06-21)


### Bug Fixes

* CSP changed after electron update ([10bed67](https://github.com/sarakusha/gmib/commit/10bed6708db029a98fe8edd1bd497ff6d3b8d634))
* deadlock at application startup if there are already running applications on the network ([8b9e76d](https://github.com/sarakusha/gmib/commit/8b9e76d49f5b598e4957244c1e29ca2ca13bb297))

## [4.2.0](https://github.com/sarakusha/gmib/compare/v4.1.0...v4.2.0) (2023-06-08)


### Features

* code improvement ([5e076c8](https://github.com/sarakusha/gmib/commit/5e076c87a119aaed9510b5e62c707107f2ed1753))
* cross-origin enabled ([0b9eb91](https://github.com/sarakusha/gmib/commit/0b9eb9188a5578cfde1e414c0014681073d4a500))
* get url for the remote session ([5cfd833](https://github.com/sarakusha/gmib/commit/5cfd83301c63a094629ee2f45207a1aac5285ce1))
* remote credentials ([24455ad](https://github.com/sarakusha/gmib/commit/24455ad83d146d3f9e02233ac12d35d843e7d38c))
* unsafeMode ([d3bc09b](https://github.com/sarakusha/gmib/commit/d3bc09bf78f72c9d7725e4419892246caad4d4f0))
* update restrictions ([d81c69f](https://github.com/sarakusha/gmib/commit/d81c69ff3fcfabc157da44a3376e2996b4f1acad))


### Bug Fixes

* iput ([05209b2](https://github.com/sarakusha/gmib/commit/05209b2c234bd1fdac70006066a87d8d5056f1f1))
* remote auth ([8d1b12c](https://github.com/sarakusha/gmib/commit/8d1b12c55dccb1be273f9de8a5d2b7a3f1dab2ea))
* typo ([d139b4f](https://github.com/sarakusha/gmib/commit/d139b4ff6b1b015ee7eb928a82a4b7114195821f))
* uncaughtException ([0ea0fa5](https://github.com/sarakusha/gmib/commit/0ea0fa523b46139cdff2d13a72fbbbcda464ef93))
* WebRTC negotiation ([5d8b933](https://github.com/sarakusha/gmib/commit/5d8b9334d43edd9ca79ed48a0623794c8704b410))
* WebRTC negotiation ([ebc2d92](https://github.com/sarakusha/gmib/commit/ebc2d92a546a734387c65b389d28782b3ee7981d))

## [4.0.0](https://github.com/sarakusha/gmib/compare/v3.6.6...v4.0.0) (2022-11-02)

## [4.1.0](https://github.com/sarakusha/gmib/compare/v3.6.6...v4.1.0) (2023-03-07)


### Features

* access to machineid for renderer ([507f623](https://github.com/sarakusha/gmib/commit/507f623e9e508628cc39e32609dd0c5e18d462bb))
* added custom and machineid useragent. ([501c0cf](https://github.com/sarakusha/gmib/commit/501c0cfaf61984587a3312acc40eb7049675ecf6))
* fixed output set ([5772c8c](https://github.com/sarakusha/gmib/commit/5772c8cbc3b965c2d26e62b6f9b8d6753a238ac6))
* manual update ([20ad441](https://github.com/sarakusha/gmib/commit/20ad4416d19ce90315d43370c7c9328b95ccc12e))
* option to disable network search for novastar devices ([c1f735a](https://github.com/sarakusha/gmib/commit/c1f735abc362a7b0e74f787dcec7cbaa5e75a19e))
* set autoUpdate log ([552b1b0](https://github.com/sarakusha/gmib/commit/552b1b0acda98252e50a7b3037caa3516365b274))
* wildcard parameter "resources" ([19c05e0](https://github.com/sarakusha/gmib/commit/19c05e088a773bdb20d713291fb6cfa2d9cf01ca))


### Bug Fixes

* c22 recognition ([626f506](https://github.com/sarakusha/gmib/commit/626f50628e3144a5773476c78c0178b31ea0307f))
* catch an error ([6c1e94e](https://github.com/sarakusha/gmib/commit/6c1e94e4983e38fce087a27467665f2c658c099a))
* catch an error ([9a7331b](https://github.com/sarakusha/gmib/commit/9a7331bb4648d1e50e0a0e7e3f457faf88287a0c))
* catch an error ([061bd56](https://github.com/sarakusha/gmib/commit/061bd56511336344b3cd10b24ed41e160215a16b))
* disable preload sandbox after upgrade electron ([133e4f1](https://github.com/sarakusha/gmib/commit/133e4f141ffc80603605c548eab9db012ceb1f38))
* icons visibility ([7082d9a](https://github.com/sarakusha/gmib/commit/7082d9aa96d5ff6db938c26e527719409dc61ffd))
* nested default ([d8f652b](https://github.com/sarakusha/gmib/commit/d8f652bf00bffdbabeeadb2e93828e76be0bcaaa))
* popup ([d15cbce](https://github.com/sarakusha/gmib/commit/d15cbce0216836e11aa6c4f3e7c5d1aea9e3c366))
* relaunch for AppImage ([88a6e4d](https://github.com/sarakusha/gmib/commit/88a6e4d71b11f6df6536dccbd3b893dc48d2da7d))

### [3.6.6](https://github.com/sarakusha/gmib/compare/v3.6.5...v3.6.6) (2022-10-31)


### Bug Fixes

* added update delay after a new device is detected ([f382d6e](https://github.com/sarakusha/gmib/commit/f382d6e717e3f30d576e39d5cdf13a76509a1777))

### 3.6.5 (2022-10-31)


### ⚠ BREAKING CHANGES

* novastar API now REST API
* Rewritten in accordance with the latest security requirements, recommendations and best practices.

### Features

* **AccordionList:** looks like a button (hover/selected) ([935e69d](https://github.com/sarakusha/gmib/commit/935e69d4a219964b48d38990c3aeea3fd630892a))
* added individual screen brightness ([08946ad](https://github.com/sarakusha/gmib/commit/08946adb9cf6cd898830e0d200700850e3e9e09a))
* added overheating protection ([5681373](https://github.com/sarakusha/gmib/commit/5681373c939fa66eeadb5eb0f993f212c8a8c251))
* added program help ([11e03d1](https://github.com/sarakusha/gmib/commit/11e03d1d7527b1d60d8ac37bef9b5961e31fed7f))
* added the ability to distinguish between serial and network devices ([a727e47](https://github.com/sarakusha/gmib/commit/a727e47223cfcffe121885540f0b89202f92de66))
* brightness sliders ([60822e2](https://github.com/sarakusha/gmib/commit/60822e2d0ffb7d36678e3236e259c735e9032bf8))
* determine if there are pending changes ([03d84af](https://github.com/sarakusha/gmib/commit/03d84afe79cd5f7d814cd71fb4f71aa4d7bd3d6a))
* display a pop-up alert if the novastar device finder application is found on the current subnet ([65c14d5](https://github.com/sarakusha/gmib/commit/65c14d59a82f08a06788987fd22be7b59d3d8d97))
* explicit selection of novastar devices ([c637ab5](https://github.com/sarakusha/gmib/commit/c637ab5faba2fc5339992e37a71de597aa1e56eb))
* **flasher:** added module reset ([613fde1](https://github.com/sarakusha/gmib/commit/613fde16fe008c88e403fbbc481c4e2abfed7413))
* implemented master browser for novastar devices ([f8b6eda](https://github.com/sarakusha/gmib/commit/f8b6eda3ca0ebe50b5791a96ef525de54e6d629c))
* improve security ([6f1c511](https://github.com/sarakusha/gmib/commit/6f1c511b7b3952d0d6f84eeb627350d467e27852))
* improved detection of remote host address ([53cb975](https://github.com/sarakusha/gmib/commit/53cb975e4171987e909b5d08be54a535c95051b3))
* increment/decrement brightness buttons ([8b1e592](https://github.com/sarakusha/gmib/commit/8b1e5924c2b54b9b167c3666249392cb802d23f2))
* IP addresses are now allowed for screens ([1ddf1cd](https://github.com/sarakusha/gmib/commit/1ddf1cd6985698294fd1306b25f22b0e00d5c03b))
* novastar rgbv/gamma/mode control ([4bd9251](https://github.com/sarakusha/gmib/commit/4bd925101bbd053d913bfb7edde459c01d63dc78))
* novastar telemetry tab ([8ec9aa9](https://github.com/sarakusha/gmib/commit/8ec9aa9d5ba6445247f9d63ff37995109325da61))
* the light sensor polling interval has been increased to 30 seconds. ([1296226](https://github.com/sarakusha/gmib/commit/12962262bac31775c81044231b74e7df4098fcc3))
* using transitions for the device list ([8a553b2](https://github.com/sarakusha/gmib/commit/8a553b2107d725ffd4070d06f820d966e360943a))
* webpack->vite, improved security ([bb50348](https://github.com/sarakusha/gmib/commit/bb503489221ce63687e690fba3bfc5416c82b4a2))


### Bug Fixes

* add source-map-support to dependencies ([06a229e](https://github.com/sarakusha/gmib/commit/06a229eda437b9b5838bbd15efdc69f10530d4c0))
* adding an existing device ([60d2942](https://github.com/sarakusha/gmib/commit/60d2942ece0cd032c9bb45d469aa5b90b6105973))
* autobrightness (suncalc) ([6a48021](https://github.com/sarakusha/gmib/commit/6a48021fc967640a21b53ad99997e62ce1127b04))
* **config:** skip null values ([58e0ba6](https://github.com/sarakusha/gmib/commit/58e0ba6d31a78f853a3466ae736b5c45ed915586))
* **desktop-entry:** add option --no-sandbox for linux ([4b6c95f](https://github.com/sarakusha/gmib/commit/4b6c95f65ee9db82638f5f6c6e27d3ae84e3a448))
* **editcell:** invalid initial value ([aebcd8a](https://github.com/sarakusha/gmib/commit/aebcd8ab0dca825b84ff4fa8e8acb3ca025c8100))
* filtering by device address ([59afe45](https://github.com/sarakusha/gmib/commit/59afe454ad543a90fef0c1a09d202d0bf47d108e))
* freeze react-imask@6.1 ([b19d4a6](https://github.com/sarakusha/gmib/commit/b19d4a64cd1d430970a38be35afe50e124c75147))
* minihost update after making changes to screen parameters ([e18a153](https://github.com/sarakusha/gmib/commit/e18a15312af3a5c327563a3523d0a49d4a3372dd))
* **minihost2:** invalid property names ([df52d71](https://github.com/sarakusha/gmib/commit/df52d71100e30ae213de9d12b39270167723b12e))
* **minihost:** invert vertical direction ([915f075](https://github.com/sarakusha/gmib/commit/915f0750bf3e9d515539ca96a34917e74fcf2bd9))
* **nibus:** improved algorithm for determining the listed devices when connecting or changing the logical address ([2864a64](https://github.com/sarakusha/gmib/commit/2864a646691e683777490f2eeb074d8ae32f6f9f))
* **quit:** application does not close if a test was shown ([a6593af](https://github.com/sarakusha/gmib/commit/a6593afb3576bbd78a242cc080022b06c5fd6b9d))
* reload devices after changing the current master browser ([ae5b4f3](https://github.com/sarakusha/gmib/commit/ae5b4f3bbf651bc80711d5bee7b4f49f30df0b57))
* resolve promise when cancelled ([0a9f123](https://github.com/sarakusha/gmib/commit/0a9f1235ce84df66c051309ce4a71e80331617fd))
* **screen:** parsing the screen address with offset and size ([8cfd6ab](https://github.com/sarakusha/gmib/commit/8cfd6aba2220d1946e46e902f5629a8e47639bb0))
* serial device polling instead of parallel ([9dbad5f](https://github.com/sarakusha/gmib/commit/9dbad5fa2c4a7ec5be596f36f09de7a55aaa047d))
* setLogLevel novastar ([8b04130](https://github.com/sarakusha/gmib/commit/8b041308ad4d065bf03a434d9931490763f5fb93))
* **TelemetryTab:** update toolbar ([f967a04](https://github.com/sarakusha/gmib/commit/f967a0461332205c3d91bf726e045ba6423bd572))
* transparent test window for some Windows PC ([d0a48e3](https://github.com/sarakusha/gmib/commit/d0a48e3fee5301304da7891281f7157d94271f21))
* **tray:** change icon in astra linux ([d17a3a2](https://github.com/sarakusha/gmib/commit/d17a3a2ee16b46bfd52b6e38ebc519647b483c60))
* updating a non-existent cache ([112b29f](https://github.com/sarakusha/gmib/commit/112b29f7c35754bf9863d3cf4a365c8a69de0690))
* updating the status of serial devices every 30 seconds ([3632d98](https://github.com/sarakusha/gmib/commit/3632d983ee61bbf8a4a908a50429089ec24d9ebd))
* wait for sessions to close before terminating the master browser ([112d28d](https://github.com/sarakusha/gmib/commit/112d28de1c6cc30abb6f98b5b47def7d662825f2))


* novastar API now REST API ([d250bec](https://github.com/sarakusha/gmib/commit/d250bece36cc2e0b57aa8105b38127f189f43157))
