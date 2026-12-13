Bun.serve({
  port: 9000,
  hostname: "0.0.0.0",
  fetch: (request) => {
    console.log(
      JSON.stringify({ second: true, path: new URL(request.url).pathname }),
    );

    return new Response("denied-by-second", { status: 403 });
  },
});
