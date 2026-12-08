import * as cdk from "aws-cdk-lib";
import { Match, Template } from "aws-cdk-lib/assertions";
import { describe, expect, it } from "vitest";
import { LandlordStack } from "../lib/landlord-stack.js";

const synth = (stage: "dev" | "prod") =>
  Template.fromStack(
    new LandlordStack(new cdk.App(), `Test-${stage}`, {
      env: { account: "123456789012", region: "eu-west-2" },
      stage,
      githubOwner: "croonster",
      githubOidcProviderArn: "arn:aws:iam::123456789012:oidc-provider/token.actions.githubusercontent.com",
      alertEmail: "alerts@example.com",
    }),
  );

describe("LandlordStack", () => {
  const t = synth("dev");

  it("blocks all public access to every bucket", () => {
    const buckets = t.findResources("AWS::S3::Bucket");
    for (const b of Object.values(buckets)) {
      expect(b.Properties.PublicAccessBlockConfiguration).toEqual({
        BlockPublicAcls: true,
        BlockPublicPolicy: true,
        IgnorePublicAcls: true,
        RestrictPublicBuckets: true,
      });
    }
  });

  it("runs the API on Node 22 ARM in London", () => {
    t.hasResourceProperties("AWS::Lambda::Function", { Runtime: "nodejs22.x", Architectures: ["arm64"] });
  });

  it("offers MFA on the user pool", () => {
    t.hasResourceProperties("AWS::Cognito::UserPool", { MfaConfiguration: "OPTIONAL" });
  });

  it("only lets this account's api and web repos assume the deploy role", () => {
    t.hasResourceProperties("AWS::IAM::Role", {
      AssumeRolePolicyDocument: Match.objectLike({
        Statement: Match.arrayWith([
          Match.objectLike({
            Condition: Match.objectLike({
              StringLike: {
                "token.actions.githubusercontent.com:sub": [
                  "repo:croonster/landlord-dashboard-api:environment:dev",
                  "repo:croonster/landlord-dashboard-web:environment:dev",
                ],
              },
            }),
          }),
        ]),
      }),
    });
  });

  it("retains data in prod", () => {
    synth("prod").hasResource("AWS::Cognito::UserPool", { DeletionPolicy: "Retain" });
  });
});
