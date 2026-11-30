# FedEx Freight LTL API - Integration Blueprint (Auth & Rating)

## 1. Authentication (OAuth 2.0)
**Endpoint:** `POST https://auth-qa.fedexfreight.com/am/oauth2/access_token` (Sandbox) / `https://auth.fedexfreight.com/am/oauth2/access_token` (Production)
**Content-Type:** `application/x-www-form-urlencoded`
**Rate Limit:** 5 calls per second. Tokens expire in 3600 seconds.

### Request Body
* `grant_type`: "client_credentials" (Required)
* `client_id`: <your_client_id> (Required)
* `client_secret`: <your_client_secret> (Required)
* `scope`: "fxf-api" (Required)

### Success Response (200 OK)
```json
{
  "access_token": "eyJhbGciOiJSUzI1...",
  "token_type": "Bearer",
  "expires_in": 3600
}
2. Rate Freight
Endpoint: POST /fxf-external-rate-auth0/fxfgw/rate/getRateQuote
Content-Type: application/json

Required Headers
authorization: Bearer <access_token>

x-client-id: <FEDEX_X_CLIENT_ID> (Freight Integrator portal app id — NOT the OAuth client UUID; default `46ORD19ZL-HXSJJ-FXFCUST-NNEZM`)

x-locale: en_US

Request Body Schema (Abridged for Quoting)

Official LTL Rates schema requires **shipper** / **recipient** with city + stateOrProvinceCode +
postalCode + countryCode. ZIP-only `origin` / `destination` yields `ORIGIN.COUNTRY.REQUIRED`.

```json
{
  "accountNumber": { "value": "202244217" },
  "rateRequestControlParameters": { "returnTransitTimes": true },
  "freightRequestedShipment": {
    "serviceType": "FEDEX_FREIGHT_ECONOMY",
    "packagingType": "YOUR_PACKAGING",
    "shipper": {
      "address": {
        "city": "PHOENIX",
        "stateOrProvinceCode": "AZ",
        "postalCode": "85043",
        "countryCode": "US",
        "residential": false
      }
    },
    "recipient": {
      "address": {
        "city": "LOS ANGELES",
        "stateOrProvinceCode": "CA",
        "postalCode": "90005",
        "countryCode": "US",
        "residential": true
      }
    },
    "requestedPackageLineItems": [
      {
        "weight": { "value": 500, "units": "LB" },
        "dimensions": { "length": 48, "width": 40, "height": 40, "units": "IN" },
        "freightClass": "CLASS_085",
        "subPackagingType": "PALLET"
      }
    ]
  },
  "carrierCodes": ["FXNL"]
}
```