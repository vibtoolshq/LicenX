# সম্পূর্ণ বাংলা Integration Guide

১. এটি unreleased Rust candidate। Approved source-এর native crate path dependency হিসেবে যোগ করুন; Tokio runtime ব্যবহার করুন। QUICK_START এবং CONFIGURATION পড়ুন। Config-এ HTTPS server origin, সঠিক app slug, actual app version এবং আলাদাভাবে owner-verified public signing key PEM দিন। Server response থেকে trust key নেবেন না, private key বা Admin token কখনো SDK-তে রাখবেন না।

২. Client::new(config,None) OS machine ID থেকে app-specific HWID বানায়। Python থেকে একই device migrate করতে চাইলে owner-approved existing HWID Some(identity) হিসেবে দিন। Automatic cross-language identity parity দাবি করা হয় না। নির্ভরযোগ্য identity না পেলে login শুরু হবে না। প্রতি launch-এ নতুন identity বানাবেন না।

৩. Host UI অথবা secure host storage থেকে key নিয়ে client.login(key).await করুন। Fresh nonce এবং trusted signature ছাড়া প্রথম login গ্রহণ হয় না। auto_login(key) একই fresh online validation করে; SDK disk-এ license key রাখে না। Client handle ধরে রাখুন যাতে background worker চলতে পারে।

৪. প্রতিটি protected operation-এর আগে is_authenticated().await বা is_valid().await ব্যবহার করুন। has_login_session UI hint মাত্র; authorization নয়। connection_state দিয়ে Online, Connected, HttpFallback, OfflineGrace, PausedUnverified, LoggedOut দেখাতে পারবেন। tier শুধু authorized অবস্থায় পাওয়া যায়।

৫. প্রথম successful login-এর পর periodic signed heartbeat শুরু হয়। প্রয়োজনে manual ping করুন। App-এর server realtime flag enable থাকলে useWebSocket=true দিন। Native WSS one-use ticket এবং verified TLS ব্যবহার করে; signed snapshot/event এবং fresh signed HTTPS fallback লাগে। Socket open বা unsigned welcome দিয়ে login অনুমোদিত নয়। Default offline grace 0; app lease অনুযায়ী ping/grace configure করুন।

৬. নতুন key login পুরোনো session-এর আগে verify হয়। Same-key validation পুরোনো binding unbind করে না। পুরোনো release ব্যর্থ হলে UI session রাখা হয় কিন্তু protected action pause; candidate release চেষ্টা হয়। Unconfirmed release থাকলে নতুন binding-এর আগে reconciliation প্রয়োজন।

৭. report_stats শুধু explicit call-এ scalar data পাঠায়। Password, token, key, HWID বা sensitive value পাঠাবেন না। Diagnostics শুধু redacted stage/code দেয়; কোনো secret log করবেন না।

৮. App exit-এর আগে logout().await করুন এবং outcome যাচাই করুন। Released = server HTTPS success; AlreadyLoggedOut = release করার verified active binding নেই; RemoteUnconfirmed = local authorization বন্ধ কিন্তু server outcome নিশ্চিত নয়। Network ফিরে এলে retry করুন। Crash বা shutdown-এ slot instant release-এর guarantee নেই। Host secure key storage এবং key deletion নিয়ন্ত্রণ করবে।

৯. SECURITY, LIFECYCLE, API_REFERENCE, TROUBLESHOOTING, COMPATIBILITY এবং BUILD_AND_RELEASE পড়ুন। Dedicated synthetic/noncustomer fixture ছাড়া production test করবেন না। Browser/WASM এখনও এই phase-এ নেই।
