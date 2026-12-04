# Step 6: Google Cloud

Create the Google sign-in client, the link-check key, and the optional contact-form and analytics keys.

**Why:** The first deploy needs the sign-in client, and the first link needs the link-check key. · **Time:** 30 to 45 minutes

## Needs
- [Step 4: Domain](04-domain.md)

## Do

This page only creates keys. Step 10 stores them: [Step 10: Secrets](10-secrets.md).

### Sign-in (required)

1. In the Google Cloud console, create a project, or pick an existing one.
2. Open Google Auth Platform and set up the consent screen with these values.

   | Setting | Value |
   | --- | --- |
   | User type | External |
   | Scopes | `openid`, `email`, `profile` |
   | Publishing status | Testing is enough. These three scopes need no test users and no Google verification. |

3. Create an OAuth client with these values.

   | Setting | Value |
   | --- | --- |
   | Application type | Web application |
   | Authorised JavaScript origin | `https://auth.<domain>` |
   | Authorised redirect URI | `https://auth.<domain>/oauth2/idpresponse` |

   If `subdomains.auth` in `config/deploy.json` is not `auth`, use that name in place of `auth` in both values.
4. Copy the client ID and client secret. Step 10 stores them.

### Web Risk (required to create links)

Every link is checked with the Web Risk API when it is created or its destination is edited. Set this up before the first link.

1. In the same project, enable the Web Risk API.
2. Create an API key and restrict it to the Web Risk API.
3. Lower the `SearchUris` quota to a per-minute cap, for example 60.
4. Add a billing budget alert for the project.
5. Copy the API key. Step 10 stores it.

### reCAPTCHA (optional)

Needed only for the contact form. Skip it if you do not enable the form.

1. Enable the reCAPTCHA Enterprise API.
2. Create a score-based key for `<domain>`.
3. Create an API key and restrict it to the reCAPTCHA Enterprise API.
4. Copy the site key, the project ID and the API key. [Step 18](18-contact-form.md) stores the API key and uses the other two.

### Analytics (optional)

1. Create a Google Analytics 4 property and a web data stream for `<domain>`.
2. Copy the measurement ID, which starts with `G-`.
3. Put it in `config/deploy.json` as `googleAnalyticsId`. [Step 7](07-deploy-json.md) covers that file.

## Check
- Google Auth Platform shows the client with the redirect URI `https://auth.<domain>/oauth2/idpresponse`.
- The Web Risk key list shows an API restriction to the Web Risk API.

## If it fails
- Google reports `redirect_uri_mismatch` at sign-in: the redirect URI differs from the value above, including the `subdomains.auth` name.

---
← [Step 5: Slow requests](05-slow-requests.md) · [Step 7: deploy.json](07-deploy-json.md) →
