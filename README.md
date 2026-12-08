# landlord-dashboard-infra

AWS infrastructure for Landlord Dashboard, written with the AWS CDK in TypeScript. Region: London (eu-west-2).

| Stack | What it creates |
| --- | --- |
| `LandlordAccount` | GitHub Actions OIDC provider (no AWS keys in GitHub) and a $1 monthly budget alert. Deploy once. |
| `LandlordDev`, `LandlordProd` | Cognito user pool (MFA available) with web and mobile clients, Lambda + HTTP API for the Express API, private S3 + CloudFront for the web app with security headers, private receipts bucket, error alarm, GitHub deploy role |

Everything is serverless, so it costs nothing while idle and fits within the AWS Free plan at first.
MongoDB runs on an Atlas free cluster in AWS London, outside this repo.

## First-time setup (a good AWS DevOps learning path)

1. **Secure the account.** Turn on MFA for the root user, create an admin user in IAM Identity Center, and sign in with `aws sso login` from then on. Never create access keys for the root user.
2. **Install and bootstrap.**
   ```sh
   pnpm install
   npx cdk bootstrap aws://<account-id>/eu-west-2
   ```
3. **Account stack and budget alert.**
   ```sh
   npx cdk deploy LandlordAccount -c alertEmail=you@example.com
   ```
4. **Database.** Create an Atlas free cluster on AWS eu-west-2. Store its connection string (no password in it):
   ```sh
   aws ssm put-parameter --name /landlord/dev/mongodb-uri --type String \
     --value "mongodb+srv://<cluster>.mongodb.net/landlord?retryWrites=true&w=majority"
   ```
   The free cluster can't use private networking, so allow access from anywhere in Atlas's IP list and rely on IAM auth.
5. **Dev stack.**
   ```sh
   npx cdk deploy LandlordDev -c alertEmail=you@example.com
   ```
   Then in Atlas, add a database user with **AWS IAM** auth using the `ApiRoleArn` output, with read/write on the `landlord` database.
6. **Wire up CI.** In each app repo, create a GitHub environment called `dev` and add repository variables from the stack outputs:
   - api: `AWS_DEPLOY_ROLE_ARN` (DeployRoleArn), `API_FUNCTION_NAME`
   - web: `AWS_DEPLOY_ROLE_ARN`, `WEB_BUCKET`, `CLOUDFRONT_DISTRIBUTION_ID`, `API_URL`, `COGNITO_USER_POOL_ID`, `COGNITO_WEB_CLIENT_ID`
   - mobile: `API_URL`, `COGNITO_DOMAIN`, `COGNITO_MOBILE_CLIENT_ID`
   The next push to `main` in api and web deploys to dev.
7. **Prod** later: same steps with `LandlordProd`, ideally in a separate AWS account, with a required reviewer on the `prod` environment.

## Day to day

```sh
pnpm test         # assertions on the synthesized templates
npx cdk diff LandlordDev
npx cdk deploy LandlordDev
```

## Security choices

- All buckets block public access and require TLS; the web bucket is reachable only through CloudFront (origin access control).
- CloudFront adds HSTS, CSP, X-Frame-Options DENY and other security headers.
- The deploy role can only be assumed by the api and web repos' `dev`/`prod` environments, and can only update the one Lambda, the web bucket and the CloudFront cache.
- API Gateway throttles at 20 requests per second (burst 50) to cap cost and abuse.
- Prod keeps data on stack deletion and has Cognito deletion protection on.
