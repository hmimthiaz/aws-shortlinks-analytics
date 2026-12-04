# Step 3: AWS SSO

Set up IAM Identity Center and an AWS CLI profile, then note the account ID and profile name for `config/deploy.json`.

**Why:** Every later command uses one named profile, and the deploy refuses any other account. · **Time:** about 15 minutes

## Needs
- [Step 1: Prerequisites](01-prerequisites.md)

## Do
1. Sign in to the AWS console and open the IAM Identity Center console. Choose **Enable**.
2. Under **Users**, create a user for yourself and finish the invitation email.
3. Under **Permission sets**, create a permission set. Use the predefined `AdministratorAccess` policy.
4. Under **AWS accounts**, select the account you deploy to. Choose **Assign users or groups**, pick your user and the permission set.
5. Configure the CLI. The wizard asks for a session name, the start URL, the Identity Center region and the scopes; then pick the account and role.
   ```sh
   aws configure sso
   ```
6. Name the profile when the wizard asks, for example `<profile>`.
7. Sign in.
   ```sh
   aws sso login --profile <profile>
   ```
8. Read the account ID.
   ```sh
   aws sts get-caller-identity --profile <profile>
   ```
9. Keep two values for [Step 7](07-deploy-json.md):

   | `config/deploy.json` key | Value |
   | --- | --- |
   | `awsProfile` | The profile name, `<profile>` |
   | `expectedAccountId` | The 12-digit `Account` from step 8 |

## Check
- `aws sts get-caller-identity --profile <profile>` → JSON with a 12-digit `Account` and an `Arn` containing `AdministratorAccess`

## If it fails
- Sessions expire. Run `aws sso login --profile <profile>` again before each deploy.
- Do not set `AWS_ACCESS_KEY_ID` together with a profile. The deploy stops if both are set.
- The deploy refuses any account other than `expectedAccountId`.

---
← [Step 2](02-costs.md) · [Step 4](04-domain.md) →
