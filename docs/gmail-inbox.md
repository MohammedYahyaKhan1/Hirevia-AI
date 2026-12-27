# Gmail and Notifications Inbox

## Configure local Gmail access

1. Sign in to [Google Cloud Console](https://console.cloud.google.com/) and select the project used by this app. Open [Gmail API](https://console.cloud.google.com/apis/library/gmail.googleapis.com) and click **Enable**.
2. In **Google Auth Platform → Branding**, click **Get started** if prompted. Enter the app name, support email and contact email. Choose **External** for personal Gmail accounts. Keep the app in **Testing** for development. In **Audience → Test users → Add users**, add the Gmail address you intend to authorize. See [Google's consent screen instructions](https://developers.google.com/workspace/guides/configure-oauth-consent).
3. In **Data Access → Add or remove scopes**, select `openid` for identity verification and `https://www.googleapis.com/auth/gmail.readonly` for reading Gmail. Save. The Gmail flow does not request sending, deleting or modifying mail. Check [Gmail scope requirements](https://developers.google.com/workspace/gmail/api/auth/scopes) before public release.
4. Open **Clients**. Edit the existing web client if the app already uses Google sign-in or Calendar. Otherwise choose **Create client → Web application**. Under **Authorized redirect URIs**, add the following URI exactly, with no trailing slash. Save without removing existing sign-in or Calendar callbacks. See [Google's web server OAuth guide](https://developers.google.com/identity/protocols/oauth2/web-server).

   `http://127.0.0.1:3000/api/auth/gmail/callback`

5. Copy the client ID and secret into the server's existing `shortlane/.env`. Keep existing unrelated entries. Generate a separate encryption key once with the command below. Save its 64-character result as GMAIL_ENCRYPTION_KEY. Do not regenerate this key at each startup. Keep the key and secret private and out of the client build, public files, and source control.

   ```powershell
   node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
   ```

   ```dotenv
   NODE_ENV=development
   GOOGLE_CLIENT_ID=<web client ID>
   GOOGLE_CLIENT_SECRET=<web client secret>
   GOOGLE_GMAIL_REDIRECT_URI=http://127.0.0.1:3000/api/auth/gmail/callback
   GMAIL_ENCRYPTION_KEY=<64 hex characters>
   ```

6. Start MongoDB, then run `npm run build` and `npm start` from the folder containing package.json. Restart the server after editing .env. Open [the local application](http://127.0.0.1:3000). The host, protocol and port must agree with the callback. For another port or domain, update the app URL, .env and Google client together. Production requires HTTPS.
7. Sign in as a verified student. Open **Email Updates → Connect Gmail**, select the test account and grant read access. Check the connected address. Select a recruiting label or enter a Gmail query such as `newer_than:60d {interview assessment shortlisted "offer letter" "application received" recruitment}`. Click **Sync Now**. Each sync checks up to 25 matching messages. Narrow the query to reach older mail.
8. Expand a message to view it and review the proposed changes. **View Email** retrieves a plain-text preview of up to 4,000 characters from the same connected mailbox. The read status reflects Gmail at import or viewing. Opening a review does not mark the original as read. Status detection is heuristic. Edit the draft before confirming an update or selecting **Add to Tracker**.
9. Disconnect to remove local credentials and request revocation. If Google cannot confirm revocation, remove the app under [Google Account connections](https://myaccount.google.com/connections). Disconnecting alone retains review history. The explicit purge option removes retained mail updates and preserves tracker records. If consent expires, reconnect and reselect your filters.

## Test without Gmail

Use NODE_ENV=development, sign in as a verified student, and open **Notifications → Inbox → Load Demo Notifications**. No Gmail credentials or campus seed are required. The 15 samples include relative timestamps, example records and a fictional Wipro registration. Open the reminder and confirm **Apply Now** to create a labelled demo application and link the sample to it. Repeating the same action returns the same application. A reset preserves applications previously created from demo notifications. Profile, practice and analytics actions open the actual app pages. Demo mail remains inside the notification record.

Star, archive and restore a notification. Try search, Important, Unread, and Mark All as Read. Reload to check persistence. **Reset Demo Notifications** replaces only your demo notifications. The other user's inbox and your real notifications remain intact. The server does not send mail or push notifications for these demos.

Real notifications follow the signed-in student's preferences. The app checks approaching interviews and open campus deadlines within 24 hours and overdue follow-ups using the profile time zone (UTC fallback). The server checks every five minutes, and an active browser checks every minute. Socket.IO delivers changes to the authenticated student's room. The separate optional reminder worker is not required for inbox demos.

Run `npm test` for the full test suite. Test data uses isolated MongoDB collections. A real Google account and the consent steps above are necessary to verify live Gmail delivery.
