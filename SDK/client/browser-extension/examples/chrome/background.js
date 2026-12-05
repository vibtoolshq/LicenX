import {registerBackground} from "./dist/index.js";
// Replace only with owner-verified public configuration, not a secret.
const config = {server_url:"https://license.example.invalid",public_key_pem:"REPLACE_WITH_TRUSTED_PUBLIC_PEM",app_name:"your-app",app_version:"1.0.0",ping_interval_seconds:1200,offline_grace_seconds:0,useWebSocket:false};
registerBackground(config,{retainSession:false});
