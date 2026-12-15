#!/usr/bin/env bash
# Crea el almacenamiento de imágenes en Azure (requiere `az login`).
#   bash backend/scripts/setup-azure.sh [region] [resource-group]
# - cuenta StorageV2, TLS 1.2, sin claves compartidas (solo Entra ID)
# - contenedor "card-images": lectura anónima de blobs individuales, sin listado
# - rol Storage Blob Data Contributor para el usuario de az (lo usa el backend en local)
# - escribe AZURE_STORAGE_ACCOUNT en .env
set -euo pipefail
cd "$(dirname "$0")/../.."
REGION="${1:-eastus2}"
RG="${2:-rg-poc-tarjetas}"
CONTAINER="card-images"

SUB=$(az account show --query id -o tsv)
echo "Suscripción: $(az account show --query name -o tsv) ($SUB)"

ACCOUNT=$(grep -E '^AZURE_STORAGE_ACCOUNT=.+' .env 2>/dev/null | cut -d= -f2 || true)
ACCOUNT="${ACCOUNT:-sttarjetas$(openssl rand -hex 4)}"

az provider register -n Microsoft.Storage --wait >/dev/null
az group create -n "$RG" -l "$REGION" --tags proyecto=poc-tarjetas -o none
echo "✔ grupo de recursos $RG ($REGION)"

if ! az storage account show -n "$ACCOUNT" -g "$RG" -o none 2>/dev/null; then
  az storage account create -n "$ACCOUNT" -g "$RG" -l "$REGION" \
    --sku Standard_LRS --kind StorageV2 --access-tier Hot \
    --min-tls-version TLS1_2 --https-only true \
    --allow-blob-public-access true --allow-shared-key-access false \
    --tags proyecto=poc-tarjetas -o none
fi
echo "✔ cuenta de almacenamiento $ACCOUNT"

SCOPE=$(az storage account show -n "$ACCOUNT" -g "$RG" --query id -o tsv)
ME=$(az ad signed-in-user show --query id -o tsv)
az role assignment create --assignee-object-id "$ME" --assignee-principal-type User \
  --role "Storage Blob Data Contributor" --scope "$SCOPE" -o none 2>/dev/null || true
echo "✔ rol Storage Blob Data Contributor para tu usuario"

# El rol puede tardar en propagarse: reintentar la creación del contenedor
for i in $(seq 1 20); do
  if az storage container create -n "$CONTAINER" --account-name "$ACCOUNT" \
       --public-access blob --auth-mode login -o none 2>/dev/null; then break; fi
  [ "$i" = 20 ] && { echo "✘ no se pudo crear el contenedor (¿el rol aún no se propaga?)"; exit 1; }
  sleep 10
done
echo "✔ contenedor $CONTAINER (lectura de blobs sin listado)"

touch .env
for kv in "IMAGE_STORE=azure" "AZURE_STORAGE_ACCOUNT=$ACCOUNT" "AZURE_STORAGE_CONTAINER=$CONTAINER"; do
  k="${kv%%=*}"
  if grep -q "^$k=" .env; then sed -i '' "s#^$k=.*#$kv#" .env; else echo "$kv" >> .env; fi
done
echo "✔ .env actualizado → https://$ACCOUNT.blob.core.windows.net/$CONTAINER"
