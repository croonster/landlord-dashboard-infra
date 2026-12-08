import * as cdk from "aws-cdk-lib";
import * as apigw from "aws-cdk-lib/aws-apigatewayv2";
import { HttpLambdaIntegration } from "aws-cdk-lib/aws-apigatewayv2-integrations";
import * as cloudfront from "aws-cdk-lib/aws-cloudfront";
import * as origins from "aws-cdk-lib/aws-cloudfront-origins";
import * as cloudwatch from "aws-cdk-lib/aws-cloudwatch";
import * as cwActions from "aws-cdk-lib/aws-cloudwatch-actions";
import * as cognito from "aws-cdk-lib/aws-cognito";
import * as iam from "aws-cdk-lib/aws-iam";
import * as lambda from "aws-cdk-lib/aws-lambda";
import * as logs from "aws-cdk-lib/aws-logs";
import * as s3 from "aws-cdk-lib/aws-s3";
import * as sns from "aws-cdk-lib/aws-sns";
import * as subs from "aws-cdk-lib/aws-sns-subscriptions";
import * as ssm from "aws-cdk-lib/aws-ssm";
import type { Construct } from "constructs";

export interface LandlordStackProps extends cdk.StackProps {
  stage: "dev" | "prod";
  githubOwner: string;
  githubOidcProviderArn: string;
  alertEmail?: string;
}

export class LandlordStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: LandlordStackProps) {
    super(scope, id, props);
    const { stage } = props;
    const isProd = stage === "prod";
    const removalPolicy = isProd ? cdk.RemovalPolicy.RETAIN : cdk.RemovalPolicy.DESTROY;

    // ---------- Web hosting: private S3 bucket behind CloudFront ----------
    const webBucket = new s3.Bucket(this, "WebBucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      removalPolicy,
      autoDeleteObjects: !isProd,
    });

    const securityHeaders = new cloudfront.ResponseHeadersPolicy(this, "SecurityHeaders", {
      securityHeadersBehavior: {
        strictTransportSecurity: { accessControlMaxAge: cdk.Duration.days(365), includeSubdomains: true, preload: true, override: true },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.STRICT_ORIGIN_WHEN_CROSS_ORIGIN, override: true },
        contentSecurityPolicy: {
          contentSecurityPolicy:
            "default-src 'self'; connect-src 'self' https://*.execute-api.eu-west-2.amazonaws.com https://cognito-idp.eu-west-2.amazonaws.com; img-src 'self' data: https:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'",
          override: true,
        },
      },
    });

    const distribution = new cloudfront.Distribution(this, "WebDistribution", {
      defaultRootObject: "index.html",
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(webBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        responseHeadersPolicy: securityHeaders,
      },
      // Single-page app: unknown paths serve index.html.
      errorResponses: [
        { httpStatus: 403, responseHttpStatus: 200, responsePagePath: "/index.html" },
        { httpStatus: 404, responseHttpStatus: 200, responsePagePath: "/index.html" },
      ],
      priceClass: cloudfront.PriceClass.PRICE_CLASS_100,
    });
    const webOrigin = `https://${distribution.distributionDomainName}`;

    // ---------- Auth: Cognito user pool ----------
    const userPool = new cognito.UserPool(this, "Users", {
      selfSignUpEnabled: true,
      signInAliases: { email: true },
      autoVerify: { email: true },
      mfa: cognito.Mfa.OPTIONAL,
      mfaSecondFactor: { otp: true, sms: false },
      passwordPolicy: { minLength: 12, requireDigits: true, requireLowercase: true, requireUppercase: true, requireSymbols: false },
      accountRecovery: cognito.AccountRecovery.EMAIL_ONLY,
      deletionProtection: isProd,
      removalPolicy,
    });
    const domain = userPool.addDomain("HostedUi", {
      cognitoDomain: { domainPrefix: `landlord-dash-${stage}-${cdk.Aws.ACCOUNT_ID}`.slice(0, 63) },
    });
    const webClient = userPool.addClient("WebClient", {
      authFlows: { userSrp: true },
      generateSecret: false,
      preventUserExistenceErrors: true,
      accessTokenValidity: cdk.Duration.minutes(30),
      refreshTokenValidity: cdk.Duration.days(1),
    });
    const mobileClient = userPool.addClient("MobileClient", {
      generateSecret: false,
      preventUserExistenceErrors: true,
      oAuth: {
        flows: { authorizationCodeGrant: true },
        scopes: [cognito.OAuthScope.OPENID, cognito.OAuthScope.EMAIL],
        callbackUrls: ["landlorddashboard://auth"],
        logoutUrls: ["landlorddashboard://signed-out"],
      },
      accessTokenValidity: cdk.Duration.minutes(30),
      refreshTokenValidity: cdk.Duration.days(30),
    });

    // ---------- Private receipts bucket (uploads via signed URLs) ----------
    const receiptsBucket = new s3.Bucket(this, "Receipts", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      encryption: s3.BucketEncryption.S3_MANAGED,
      enforceSSL: true,
      versioned: isProd,
      removalPolicy,
      autoDeleteObjects: !isProd,
      cors: [{ allowedMethods: [s3.HttpMethods.PUT, s3.HttpMethods.GET], allowedOrigins: [webOrigin], allowedHeaders: ["*"] }],
    });

    // ---------- API: Express on Lambda behind an HTTP API ----------
    // Set this once by hand (it holds no password: Atlas uses the Lambda role via IAM auth):
    //   aws ssm put-parameter --name /landlord/<stage>/mongodb-uri --type String \
    //     --value "mongodb+srv://<cluster>.mongodb.net/landlord?retryWrites=true"
    const mongoUri = ssm.StringParameter.valueForStringParameter(this, `/landlord/${stage}/mongodb-uri`);

    const apiFn = new lambda.Function(this, "ApiFunction", {
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      handler: "lambda.handler",
      // Placeholder until the api repo's CI uploads the real bundle.
      code: lambda.Code.fromInline(
        "exports.handler = async () => ({ statusCode: 503, body: JSON.stringify({ error: 'API not deployed yet' }) });",
      ),
      memorySize: 512,
      timeout: cdk.Duration.seconds(10),
      environment: {
        NODE_ENV: "production",
        NODE_OPTIONS: "--enable-source-maps",
        MONGODB_URI: mongoUri,
        MONGODB_AUTH: "iam",
        COGNITO_USER_POOL_ID: userPool.userPoolId,
        COGNITO_CLIENT_IDS: `${webClient.userPoolClientId},${mobileClient.userPoolClientId}`,
        CORS_ORIGINS: isProd ? webOrigin : `${webOrigin},http://localhost:5173`,
        RECEIPTS_BUCKET: receiptsBucket.bucketName,
      },
      logGroup: new logs.LogGroup(this, "ApiLogs", { retention: logs.RetentionDays.ONE_MONTH, removalPolicy }),
      tracing: lambda.Tracing.ACTIVE,
    });
    receiptsBucket.grantReadWrite(apiFn);

    const httpApi = new apigw.HttpApi(this, "HttpApi", {
      defaultIntegration: new HttpLambdaIntegration("ApiIntegration", apiFn),
      corsPreflight: {
        allowOrigins: isProd ? [webOrigin] : [webOrigin, "http://localhost:5173"],
        allowMethods: [apigw.CorsHttpMethod.ANY],
        allowHeaders: ["authorization", "content-type"],
        maxAge: cdk.Duration.hours(1),
      },
    });
    // Throttle the whole API so a runaway client can't run up a bill.
    const defaultStage = httpApi.defaultStage!.node.defaultChild as apigw.CfnStage;
    defaultStage.defaultRouteSettings = { throttlingBurstLimit: 50, throttlingRateLimit: 20 };

    // ---------- Alarms ----------
    if (props.alertEmail) {
      const topic = new sns.Topic(this, "Alerts");
      topic.addSubscription(new subs.EmailSubscription(props.alertEmail));
      new cloudwatch.Alarm(this, "ApiErrors", {
        metric: apiFn.metricErrors({ period: cdk.Duration.minutes(5) }),
        threshold: 5,
        evaluationPeriods: 1,
        treatMissingData: cloudwatch.TreatMissingData.NOT_BREACHING,
      }).addAlarmAction(new cwActions.SnsAction(topic));
    }

    // ---------- GitHub Actions deploy role (OIDC, no stored keys) ----------
    const provider = iam.OpenIdConnectProvider.fromOpenIdConnectProviderArn(this, "GitHubOidc", props.githubOidcProviderArn);
    const deployRole = new iam.Role(this, "GitHubDeployRole", {
      description: `Lets landlord-dashboard api and web repos deploy to ${stage}`,
      maxSessionDuration: cdk.Duration.hours(1),
      assumedBy: new iam.WebIdentityPrincipal(provider.openIdConnectProviderArn, {
        StringEquals: { "token.actions.githubusercontent.com:aud": "sts.amazonaws.com" },
        StringLike: {
          "token.actions.githubusercontent.com:sub": [
            `repo:${props.githubOwner}/landlord-dashboard-api:environment:${stage}`,
            `repo:${props.githubOwner}/landlord-dashboard-web:environment:${stage}`,
          ],
        },
      }),
    });
    deployRole.addToPolicy(new iam.PolicyStatement({ actions: ["lambda:UpdateFunctionCode", "lambda:PublishVersion"], resources: [apiFn.functionArn] }));
    webBucket.grantReadWrite(deployRole);
    webBucket.grantDelete(deployRole);
    deployRole.addToPolicy(
      new iam.PolicyStatement({
        actions: ["cloudfront:CreateInvalidation"],
        resources: [`arn:aws:cloudfront::${this.account}:distribution/${distribution.distributionId}`],
      }),
    );

    // ---------- Outputs: copy these into the GitHub repo variables and .env files ----------
    new cdk.CfnOutput(this, "ApiUrl", { value: httpApi.apiEndpoint });
    new cdk.CfnOutput(this, "ApiFunctionName", { value: apiFn.functionName });
    new cdk.CfnOutput(this, "ApiRoleArn", { value: apiFn.role!.roleArn, description: "Add as an AWS IAM database user in Atlas" });
    new cdk.CfnOutput(this, "WebUrl", { value: webOrigin });
    new cdk.CfnOutput(this, "WebBucketName", { value: webBucket.bucketName });
    new cdk.CfnOutput(this, "CloudFrontDistributionId", { value: distribution.distributionId });
    new cdk.CfnOutput(this, "UserPoolId", { value: userPool.userPoolId });
    new cdk.CfnOutput(this, "WebClientId", { value: webClient.userPoolClientId });
    new cdk.CfnOutput(this, "MobileClientId", { value: mobileClient.userPoolClientId });
    new cdk.CfnOutput(this, "CognitoDomain", { value: domain.baseUrl() });
    new cdk.CfnOutput(this, "DeployRoleArn", { value: deployRole.roleArn });
  }
}
