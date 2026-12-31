# 01-tier1-app — Roastwell Coffee (1-Tier Specialty Coffee Retail SPA)

**Industry:** Food & Beverage / Direct-to-Consumer Specialty Coffee Retail  
**Architecture:** 1-tier static React + Vite SPA served by unprivileged Nginx on port `8080`. Features a single-origin coffee catalog with roast filtering, a live pour-over brew ratio calculator (exportable JSON brew cards), and a `localStorage`-persisted subscription bag.

## Service Contract

| Service | Directory | Runtime | Container Port | Liveness Probe | Readiness Probe | Environment Variables |
| --- | --- | --- | --- | --- | --- | --- |
| `solstice-frontend` | `./frontend` | Nginx 1.27 Alpine (built via Node 20 Alpine) | `8080` | `GET /healthz` | `GET /readyz` | `NGINX_PORT`, `APP_ENV`, `APP_VERSION` |

Routes exposed by Nginx:
- `GET /` — SPA entry with fallback `try_files $uri $uri/ /index.html;`
- `GET /runtime-info.json` — uncached JSON metadata (`service`, `industry`, `tier`, `env`, `version`, `port`)
- `GET /assets/*` — immutable 1-year cache headers for Vite-fingerprinted bundles
- `GET /healthz` & `GET /readyz` — Kubernetes liveness and readiness probe responses

Note: This repository intentionally omits `docker-compose.yml`, CI/CD workflow files, and Kubernetes YAML files on disk. Use the complete reference configurations below externally.

---

## 1. Docker Compose V2 Guide

### Example `docker-compose.yml` (create outside this repository when testing)

```yaml
name: tier1-solstice-roasters

services:
  frontend:
    image: registry.example.com/k8s-practice/solstice-roasters-frontend:1.0.0
    build:
      context: ./frontend
      dockerfile: Dockerfile
      args:
        APP_ENV: local
        APP_VERSION: 1.0.0
    container_name: solstice-frontend
    restart: unless-stopped
    ports:
      - "8080:8080"
    environment:
      NGINX_PORT: "8080"
      APP_ENV: "local"
      APP_VERSION: "1.0.0"
    read_only: true
    tmpfs:
      - /tmp
      - /var/cache/nginx
      - /var/run
      - /etc/nginx/conf.d
    security_opt:
      - no-new-privileges:true
    cap_drop:
      - ALL
    healthcheck:
      test: ["CMD", "curl", "-fsS", "http://127.0.0.1:8080/healthz"]
      interval: 15s
      timeout: 3s
      retries: 3
      start_period: 5s
```

### Local testing commands

```bash
docker compose up --build -d
docker compose ps
curl -i http://localhost:8080/healthz
curl -i http://localhost:8080/readyz
curl -s http://localhost:8080/runtime-info.json | jq .
curl -sI http://localhost:8080/ | grep -iE 'x-content-type|x-frame|referrer-policy|content-security-policy'
docker compose logs -f frontend
docker compose down --remove-orphans
```

---

## 2. CI/CD Pipeline Guide

The pipeline verifies the React/Vite production bundle, builds and scans the Nginx image with Trivy, generates a CycloneDX SBOM, signs the digest with Cosign, and deploys progressively to `staging` and `production`.

### Pipeline stages (example `.github/workflows/tier1-cicd.yml`)

```yaml
name: solstice-roasters-cicd

on:
  push:
    branches: [main]
    paths: ["01-tier1-app/**"]
  pull_request:
    paths: ["01-tier1-app/**"]

env:
  REGISTRY: registry.example.com
  IMAGE_NAME: k8s-practice/solstice-roasters-frontend
  APP_DIR: 01-tier1-app/frontend

permissions:
  contents: read
  id-token: write
  packages: write

jobs:
  test-and-build-spa:
    runs-on: ubuntu-latest
    defaults:
      run:
        working-directory: ${{ env.APP_DIR }}
    steps:
      - uses: actions/checkout@v4
      - uses: actions/setup-node@v4
        with:
          node-version: "20"
      - run: npm install --no-audit --no-fund
      - run: npm run build
      - name: Verify built dist artifacts exist
        run: test -f dist/index.html && ls -lh dist/assets

  container-build-scan-sign:
    needs: test-and-build-spa
    runs-on: ubuntu-latest
    outputs:
      image_digest: ${{ steps.build.outputs.digest }}
    steps:
      - uses: actions/checkout@v4
      - uses: docker/setup-buildx-action@v3
      - uses: docker/login-action@v3
        if: github.event_name != 'pull_request'
        with:
          registry: ${{ env.REGISTRY }}
          username: ${{ secrets.REGISTRY_USERNAME }}
          password: ${{ secrets.REGISTRY_PASSWORD }}

      - name: Build and push immutable image
        id: build
        uses: docker/build-push-action@v6
        with:
          context: ${{ env.APP_DIR }}
          file: ${{ env.APP_DIR }}/Dockerfile
          push: ${{ github.event_name != 'pull_request' }}
          load: ${{ github.event_name == 'pull_request' }}
          build-args: |
            APP_ENV=production
            APP_VERSION=${{ github.sha }}
          tags: |
            ${{ env.REGISTRY }}/${{ env.IMAGE_NAME }}:sha-${{ github.sha }}
            ${{ env.REGISTRY }}/${{ env.IMAGE_NAME }}:1.0.0
          cache-from: type=gha
          cache-to: type=gha,mode=max

      - name: Run Trivy image vulnerability scan
        uses: aquasecurity/trivy-action@0.28.0
        with:
          image-ref: ${{ env.REGISTRY }}/${{ env.IMAGE_NAME }}:sha-${{ github.sha }}
          exit-code: "1"
          ignore-unfixed: true
          severity: CRITICAL,HIGH

      - name: Generate CycloneDX SBOM
        if: github.event_name != 'pull_request'
        uses: anchore/sbom-action@v0.17.8
        with:
          image: ${{ env.REGISTRY }}/${{ env.IMAGE_NAME }}@${{ steps.build.outputs.digest }}
          format: cyclonedx-json
          output-file: solstice-frontend-sbom.json

      - name: Sign image digest with Cosign
        if: github.event_name != 'pull_request'
        run: |
          cosign sign --yes \
            "${{ env.REGISTRY }}/${{ env.IMAGE_NAME }}@${{ steps.build.outputs.digest }}"

  deploy-staging:
    if: github.ref == 'refs/heads/main'
    needs: container-build-scan-sign
    runs-on: ubuntu-latest
    environment: staging
    steps:
      - run: |
          mkdir -p ~/.kube
          echo "${{ secrets.STAGING_KUBECONFIG_B64 }}" | base64 -d > ~/.kube/config
          IMAGE="${{ env.REGISTRY }}/${{ env.IMAGE_NAME }}@${{ needs.container-build-scan-sign.outputs.image_digest }}"
          kubectl -n solstice-staging set image deployment/solstice-frontend frontend="${IMAGE}"
          kubectl -n solstice-staging rollout status deployment/solstice-frontend --timeout=180s
          curl -fsS https://staging.solsticeroasters.example.com/healthz

  deploy-production:
    if: github.ref == 'refs/heads/main'
    needs: [container-build-scan-sign, deploy-staging]
    runs-on: ubuntu-latest
    environment: production
    steps:
      - run: |
          mkdir -p ~/.kube
          echo "${{ secrets.PROD_KUBECONFIG_B64 }}" | base64 -d > ~/.kube/config
          cosign verify \
            --certificate-identity-regexp="https://github.com/${{ github.repository }}/" \
            --certificate-oidc-issuer="https://token.actions.githubusercontent.com" \
            "${{ env.REGISTRY }}/${{ env.IMAGE_NAME }}@${{ needs.container-build-scan-sign.outputs.image_digest }}"
          IMAGE="${{ env.REGISTRY }}/${{ env.IMAGE_NAME }}@${{ needs.container-build-scan-sign.outputs.image_digest }}"
          kubectl -n solstice-prod set image deployment/solstice-frontend frontend="${IMAGE}"
          kubectl -n solstice-prod rollout status deployment/solstice-frontend --timeout=180s
```

---

## 3. Kubernetes YAML Guide

Includes Namespace, ConfigMap, registry Secret, optional PVC (for seasonal roast banner JSON assets), Deployment with probes/limits/non-root security context, ClusterIP Service, TLS Ingress, and PodDisruptionBudget.

```yaml
apiVersion: v1
kind: Namespace
metadata:
  name: solstice-prod
---
apiVersion: v1
kind: ConfigMap
metadata:
  name: solstice-frontend-config
  namespace: solstice-prod
data:
  NGINX_PORT: "8080"
  APP_ENV: "production"
  APP_VERSION: "1.0.0"
---
apiVersion: v1
kind: Secret
metadata:
  name: registry-pull-secret
  namespace: solstice-prod
type: kubernetes.io/dockerconfigjson
stringData:
  .dockerconfigjson: '{"auths":{"registry.example.com":{"username":"CHANGE_ME","password":"CHANGE_ME"}}}'
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: solstice-seasonal-assets
  namespace: solstice-prod
spec:
  accessModes: ["ReadOnlyMany"]
  storageClassName: standard
  resources:
    requests:
      storage: 1Gi
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: solstice-frontend
  namespace: solstice-prod
  labels:
    app.kubernetes.io/name: solstice-frontend
spec:
  replicas: 2
  revisionHistoryLimit: 5
  strategy:
    type: RollingUpdate
    rollingUpdate:
      maxUnavailable: 0
      maxSurge: 1
  selector:
    matchLabels:
      app.kubernetes.io/name: solstice-frontend
  template:
    metadata:
      labels:
        app.kubernetes.io/name: solstice-frontend
    spec:
      imagePullSecrets:
        - name: registry-pull-secret
      securityContext:
        runAsNonRoot: true
        runAsUser: 101
        runAsGroup: 101
        seccompProfile:
          type: RuntimeDefault
      containers:
        - name: frontend
          image: registry.example.com/k8s-practice/solstice-roasters-frontend:1.0.0
          ports:
            - name: http
              containerPort: 8080
          envFrom:
            - configMapRef:
                name: solstice-frontend-config
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities:
              drop: ["ALL"]
          startupProbe:
            httpGet: { path: /healthz, port: http }
            failureThreshold: 10
            periodSeconds: 3
          livenessProbe:
            httpGet: { path: /healthz, port: http }
            periodSeconds: 15
            timeoutSeconds: 3
          readinessProbe:
            httpGet: { path: /readyz, port: http }
            periodSeconds: 10
            timeoutSeconds: 2
          resources:
            requests: { cpu: 50m, memory: 64Mi }
            limits: { cpu: 200m, memory: 128Mi }
          volumeMounts:
            - { name: tmp, mountPath: /tmp }
            - { name: nginx-cache, mountPath: /var/cache/nginx }
            - { name: nginx-run, mountPath: /var/run }
            - { name: nginx-conf-d, mountPath: /etc/nginx/conf.d }
      volumes:
        - { name: tmp, emptyDir: {} }
        - { name: nginx-cache, emptyDir: {} }
        - { name: nginx-run, emptyDir: {} }
        - { name: nginx-conf-d, emptyDir: {} }
---
apiVersion: v1
kind: Service
metadata:
  name: solstice-frontend
  namespace: solstice-prod
spec:
  type: ClusterIP
  selector:
    app.kubernetes.io/name: solstice-frontend
  ports:
    - { name: http, port: 80, targetPort: http }
---
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: solstice-frontend
  namespace: solstice-prod
  annotations:
    cert-manager.io/cluster-issuer: letsencrypt-prod
    nginx.ingress.kubernetes.io/ssl-redirect: "true"
spec:
  ingressClassName: nginx
  tls:
    - hosts: [solsticeroasters.example.com]
      secretName: solstice-tls
  rules:
    - host: solsticeroasters.example.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: solstice-frontend
                port:
                  number: 80
---
apiVersion: policy/v1
kind: PodDisruptionBudget
metadata:
  name: solstice-frontend-pdb
  namespace: solstice-prod
spec:
  minAvailable: 1
  selector:
    matchLabels:
      app.kubernetes.io/name: solstice-frontend
```

---

## 4. On-Premises vs. Cloud Deployment Guide

| Concern | On-Premises Kubernetes (bare-metal / kubeadm / RKE2) | Managed Cloud (EKS / GKE / AKS) |
| --- | --- | --- |
| **StorageClasses & CSI Drivers** | For shared seasonal storefront assets (`ReadOnlyMany`), deploy **Rook-CephFS** or `nfs-subdir-external-provisioner`. Bare-metal `local-path` only supports `ReadWriteOnce`. | Use **EFS** (`efs.csi.aws.com`), **Filestore** (`filestore.csi.storage.gke.io`), or **Azure Files** (`file.csi.azure.com`). |
| **LoadBalancer / MetalLB** | Install **MetalLB** (L2 or BGP) to assign a LAN VIP to `ingress-nginx`, keeping `solstice-frontend` as `ClusterIP`. | Cloud controller provisions NLB/ALB, Cloud Load Balancing, or Azure LB automatically. |
| **TLS Termination** | `cert-manager` with DNS-01 challenges (Cloudflare/Route53) for private networks, or internal Vault PKI for roastery kiosks. | `cert-manager` HTTP-01/DNS-01 or native ACM / ManagedCertificate / App Gateway TLS. |
| **Container Registries** | Private **Harbor** with built-in Trivy scanning and pull-through proxy caching. | Amazon ECR, Google Artifact Registry, or Azure Container Registry with Workload Identity pulls. |
| **Edge Caching** | Serve directly from Nginx replicas with `Cache-Control: public, immutable` on `/assets/`. | Place CloudFront / Cloud CDN / Front Door in front of the Ingress for global low-latency storefront delivery. |


---

## 5. Live AWS & Custom Domain Hosting Guide (`coffee.yourdomain.com`)

Follow these exact steps to run **Roastwell Coffee** live on AWS with your own domain and free HTTPS (ACM).

### Prerequisites

- AWS CLI v2 configured (`aws configure`), `eksctl`, `kubectl`, `docker`, and `jq`
- A registered domain hosted in **Amazon Route 53** (or external DNS where you can add CNAME records)

```bash
export AWS_REGION="us-east-1"
export AWS_ACCOUNT_ID="$(aws sts get-caller-identity --query Account --output text)"
export DOMAIN="coffee.yourdomain.com"
export ECR_BASE="${AWS_ACCOUNT_ID}.dkr.ecr.${AWS_REGION}.amazonaws.com"
export CLUSTER_NAME="kubelab-prod"
```

### Step 1: Create ECR Repository, Build & Push

```bash
aws ecr create-repository --repository-name solstice-roasters/frontend --region "$AWS_REGION" || true
aws ecr get-login-password --region "$AWS_REGION" | docker login --username AWS --password-stdin "$ECR_BASE"

docker build --platform linux/amd64 \
  -t "${ECR_BASE}/solstice-roasters/frontend:1.0.0" \
  ./frontend
docker push "${ECR_BASE}/solstice-roasters/frontend:1.0.0"
```

### Step 2: Create EKS Cluster (Skip if Already Created for Another Lab)

```bash
eksctl create cluster \
  --name "$CLUSTER_NAME" \
  --region "$AWS_REGION" \
  --nodegroup-name general-cpu \
  --node-type t3.medium \
  --nodes 2 --nodes-min 1 --nodes-max 4 \
  --managed
```

Install the AWS Load Balancer Controller (once per cluster) so `Ingress` provisions a real ALB automatically:

```bash
helm repo add eks https://aws.github.io/eks-charts && helm repo update
helm upgrade --install aws-load-balancer-controller eks/aws-load-balancer-controller \
  -n kube-system \
  --set clusterName="$CLUSTER_NAME" \
  --set region="$AWS_REGION" \
  --set vpcId="$(aws eks describe-cluster --name "$CLUSTER_NAME" --region "$AWS_REGION" --query 'cluster.resourcesVpcConfig.vpcId' --output text)"
```

### Step 3: Request Free ACM TLS Certificate & Validate DNS

```bash
CERT_ARN=$(aws acm request-certificate \
  --region "$AWS_REGION" \
  --domain-name "$DOMAIN" \
  --validation-method DNS \
  --query CertificateArn --output text)
echo "CERT_ARN=$CERT_ARN"

# View the DNS validation CNAME record to add in Route 53 (or your registrar)
aws acm describe-certificate \
  --region "$AWS_REGION" \
  --certificate-arn "$CERT_ARN" \
  --query 'Certificate.DomainValidationOptions[0].ResourceRecord'
```

Wait until `--query 'Certificate.Status'` returns `"ISSUED"`.

### Step 4: Deploy with HTTPS ALB Ingress

Apply the Deployment + Service from Section 3 (replacing the image with `${ECR_BASE}/solstice-roasters/frontend:1.0.0`) and create this AWS ALB Ingress in a scratch file:

```yaml
apiVersion: networking.k8s.io/v1
kind: Ingress
metadata:
  name: solstice-alb
  namespace: solstice-prod
  annotations:
    alb.ingress.kubernetes.io/scheme: internet-facing
    alb.ingress.kubernetes.io/target-type: ip
    alb.ingress.kubernetes.io/certificate-arn: "${CERT_ARN}"
    alb.ingress.kubernetes.io/listen-ports: '[{"HTTP":80},{"HTTPS":443}]'
    alb.ingress.kubernetes.io/ssl-redirect: "443"
    alb.ingress.kubernetes.io/healthcheck-path: /healthz
spec:
  ingressClassName: alb
  rules:
    - host: coffee.yourdomain.com
      http:
        paths:
          - path: /
            pathType: Prefix
            backend:
              service:
                name: frontend
                port:
                  number: 8080
```

### Step 5: Point Route 53 Domain & Verify Live

```bash
ALB_DNS=$(kubectl -n solstice-prod get ingress solstice-alb -o jsonpath='{.status.loadBalancer.ingress[0].hostname}')
echo "Point CNAME ${DOMAIN} -> ${ALB_DNS}"

# Verify live HTTPS & health endpoint
curl -i "https://${DOMAIN}/healthz"
curl -sS "https://${DOMAIN}/runtime-info.json" | jq .
```

### Step 6: Alternative Serverless AWS Option (Zero Idle Cost)

Because this tier is static, you can also host `frontend/dist` directly on **Amazon S3 + CloudFront + ACM** (`npm run build && aws s3 sync ./dist s3://<bucket> --delete`).

### Cost Cleanup

```bash
kubectl delete namespace solstice-prod
aws ecr delete-repository --repository-name solstice-roasters/frontend --force --region "$AWS_REGION"
# Only delete the cluster once you finish practicing all 6 projects:
# eksctl delete cluster --name "$CLUSTER_NAME" --region "$AWS_REGION"
```

---

## 6. Operations, Security, Cost & Troubleshooting Runbook

### Route 53 Hosted Zone & ACM Validation (One-Time AWS Setup)
If your domain is already registered with another registrar (GoDaddy, Namecheap, Cloudflare), create a Route 53 Hosted Zone and copy the 4 assigned `NS` records to your registrar:

```bash
ZONE_ID=$(aws route53 create-hosted-zone \
  --name "yourdomain.com" \
  --caller-reference "roastwell-$(date +%s)" \
  --query 'HostedZone.Id' --output text)

# Inspect the 4 nameservers to update at your domain registrar
aws route53 get-hosted-zone --id "$ZONE_ID" \
  --query 'DelegationSet.NameServers' --output table

# Wait for ACM DNS certificate validation to reach ISSUED
aws acm wait certificate-validated --region "$AWS_REGION" --certificate-arn "$CERT_ARN"

# Point coffee.yourdomain.com -> ALB hostname (replace HOSTED_ZONE_ID of your ALB region)
aws route53 change-resource-record-sets --hosted-zone-id "$ZONE_ID" --change-batch '{
  "Changes": [{
    "Action": "UPSERT",
    "ResourceRecordSet": {
      "Name": "coffee.yourdomain.com",
      "Type": "CNAME",
      "TTL": 300,
      "ResourceRecords": [{ "Value": "<ALB_DNS_HOSTNAME>" }]
    }
  }]
}'
```

### AWS Load Balancer Controller Install (Shared Across All 6 Projects)
Run this once per EKS cluster so `ingressClassName: alb` Ingress resources automatically provision HTTPS ALBs:

```bash
helm repo add eks https://aws.github.io/eks-charts && helm repo update
helm upgrade --install aws-load-balancer-controller eks/aws-load-balancer-controller \
  -n kube-system \
  --set clusterName="$CLUSTER_NAME" \
  --set serviceAccount.create=true \
  --set serviceAccount.name=aws-load-balancer-controller \
  --set region="$AWS_REGION"
kubectl -n kube-system rollout status deployment/aws-load-balancer-controller
```

### Estimated Monthly AWS Cost (us-east-1, Always-On Baseline)

| AWS Component | EKS + ALB Practice | Low-Cost S3 + CloudFront Alternative |
| --- | --- | --- |
| **Compute** | 2x `t3.small` worker nodes (~$30/mo) | $0 (static object hosting) |
| **Control Plane** | EKS cluster (~$72/mo, shared across all 6 apps) | $0 |
| **Load Balancing / CDN** | Application Load Balancer (~$18/mo + LCU) | CloudFront Free Tier (~$0–$2/mo) |
| **TLS & DNS** | ACM Public Cert ($0) + Route 53 Hosted Zone ($0.50/mo) | ACM ($0) + Route 53 ($0.50/mo) |
| **Registry** | ECR (~$0.10/GB-mo) | N/A |

### Zero-Downtime Rollout & Rollback Commands

```bash
# Watch rolling update without dropping connections
kubectl -n solstice-prod rollout status deployment/frontend --timeout=120s

# Check revision history and roll back immediately if /healthz or UI regresses
kubectl -n solstice-prod rollout history deployment/frontend
kubectl -n solstice-prod rollout undo deployment/frontend
```

### Troubleshooting Reference

| Symptom | Likely Cause | Diagnostic Command & Fix |
| --- | --- | --- |
| **ALB stays `ADDRESS` blank** | AWS Load Balancer Controller missing or missing IAM permissions | `kubectl -n kube-system logs deploy/aws-load-balancer-controller` |
| **ACM stuck `PENDING_VALIDATION`** | DNS CNAME validation record not added in Route 53 or registrar | `aws acm describe-certificate --certificate-arn "$CERT_ARN"` and verify `dig CNAME _acme...` |
| **`502` or unhealthy ALB target** | Target port mismatch (must be `8080`, not `80`) or Nginx non-root permission error | `kubectl -n solstice-prod describe targetgroupbindings` and `kubectl -n solstice-prod logs deploy/frontend` |
| **Client-side route returns `404`** | Missing SPA fallback `try_files $uri $uri/ /index.html;` in `nginx.conf` | `curl -i "https://${DOMAIN}/catalog/espresso"` should return `200 OK` |
| **`ImagePullBackOff` on EKS** | Node IAM role missing ECR read policy or ARM/AMD64 arch mismatch | Rebuild with `--platform linux/amd64` and attach `AmazonEC2ContainerRegistryReadOnly` |

### Production Go-Live Checklist
- Immutable version tags (`1.0.0`, Git SHA) pushed to ECR — never `:latest` in production.
- Unprivileged Nginx (`uid 101`) running on port `8080` with `readOnlyRootFilesystem: true` and `emptyDir` mounts for `/var/cache/nginx` and `/tmp`.
- HTTP (`80`) redirected to HTTPS (`443`) using ACM TLS 1.3 policy (`ELBSecurityPolicy-TLS13-1-2-2021-06`).
- Security headers (`X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`) verified via `curl -I "https://${DOMAIN}"`.
- `/runtime-info.json` served with `Cache-Control: no-store` while `/assets/*` uses immutable long-lived caching.
