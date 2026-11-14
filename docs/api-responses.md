# API response format

JSON endpoints use this response shape:

```json
{
  "success": true,
  "message": "Request successful",
  "meta": {},
  "data": { "id": "example-id" }
}
```

`ApiResponseModule` is imported once by `AppModule`. It registers a global `ResponseInterceptor` for successful responses and an `ApiExceptionFilter` for failures. A filter is needed because guards run before interceptors: a JWT rejection must also receive the standard error response.

## Ordinary responses

Return the actual value from your controller as usual:

```ts
@Get('me')
me(@CurrentUser() user: AuthUser) {
  return user;
}
```

The interceptor puts it in `data`. Arrays stay arrays, objects stay objects, and an empty list stays `[]`. Null/undefined become `data: null`. Existing scaffold routes returning strings still have strings in `data`; the wrapper does not fabricate objects from them. Other scalar values, including `false` and `0`, are preserved.

Without customization, `message` is `"Request successful"` and `meta` is `{}`.

## A custom message

Import `apiResponse` from `src/common/helpers/response.helper.ts` using the relative path for your file:

```ts
const data = await this.authService.login(user);
return apiResponse(data, { message: 'Login successful' });
```

The HTTP response is:

```json
{
  "success": true,
  "message": "Login successful",
  "meta": {},
  "data": { "access_token": "your-signed-token" }
}
```

The helper is optional. It marks customization explicitly, so a normal domain object containing its own `message`, `data`, `meta`, or `success` fields remains intact inside `data`.

Call the helper after awaiting an asynchronous service result. Do not pass an unresolved promise as its data.

## Pagination metadata

After your service/query has produced `users`, `page`, `limit`, and `total`:

```ts
return apiResponse(users, {
  message: 'Users fetched',
  meta: {
    page,
    limit,
    total,
    totalPages: Math.ceil(total / limit),
  },
});
```

Example response:

```json
{
  "success": true,
  "message": "Users fetched",
  "meta": {
    "page": 1,
    "limit": 10,
    "total": 25,
    "totalPages": 3
  },
  "data": [{ "id": "example-id", "firstName": "Ada" }]
}
```

The query/service is responsible for pagination and counting. Validate a positive integer `page` and `limit` before querying or calculating pages. `total` means the total number of matching records, not just the current array length. The helper carries the metadata you supply; it does not read query parameters, fetch rows, or calculate totals automatically.

`ResponseMeta` includes typed `page`, `limit`, `total`, and `totalPages` fields and allows extra metadata such as `hasNextPage` or a cursor.

## Errors

Throw Nest exceptions normally:

```ts
throw new ConflictException('Email is already registered');
```

The response keeps HTTP **409** and has this body:

```json
{
  "success": false,
  "message": "Email is already registered",
  "meta": {},
  "data": null
}
```

The shared duplicate-constraint helper already throws this exception for the known email index, so it uses the same response format automatically. Errors such as 400, 401, 404, and 409 retain their HTTP status. Successful POST routes retain Nest's default 201 unless the route sets another status explicitly.

Do not return `{ success: false }` from a normal successful handler to signal an HTTP failure. Throw the appropriate exception so the filter sets both the failure body and HTTP status correctly.

When a `ValidationPipe` throws a validation-message array, the filter joins the messages into the top-level string and preserves individual messages under `meta.errors`:

```json
{
  "success": false,
  "message": "name must be a string; name should not be empty",
  "meta": {
    "errors": ["name must be a string", "name should not be empty"]
  },
  "data": null
}
```

The response module does not install a global ValidationPipe or change the guard/pipe execution order. Validation runs only where configured. The exact order of validation messages may vary with the DTO.

Unexpected exceptions produce HTTP 500 and a generic `"Internal server error"` message. HTTP exceptions with 5xx statuses also use that generic message while preserving their status. Internal query details are not returned to clients.

## File downloads and empty responses

`StreamableFile` responses are passed through for downloads. HTTP 204 and 304 responses remain bodyless. Handlers that directly write through `@Res()` own their response and do not use automatic JSON wrapping; use ordinary return values when you want this format.

## Authentication examples in this project

- Login returns a message and the token under `data.access_token`.
- Registration returns `data.id`, `data.firstName`, `data.lastName`, and `data.email`; the saved password hash is excluded.
- `/auth/me` returns the authenticated principal under `data`.

Clients that previously read a token from `response.access_token` must now read `response.data.access_token` from the parsed JSON body. With Axios, which has its own `response.data` property, that would be `axiosResponse.data.data.access_token`.

## Files

- [Response types](../src/common/interfaces/api-response.interface.ts)
- [Response helper](../src/common/helpers/response.helper.ts)
- [Success interceptor](../src/common/interceptors/response.interceptor.ts)
- [Exception filter](../src/common/filters/api-exception.filter.ts)
- [Global response module](../src/common/api-response.module.ts)
- [HTTP integration tests](../test/response-envelope.e2e-spec.ts)

Run the focused tests without a database:

```bash
npm run test:e2e -- --runInBand response-envelope
```
