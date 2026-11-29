import { buildApp } from "./app";

const port = Number(process.env.API_PORT ?? 4000);
buildApp()
  .listen({ port, host: "0.0.0.0" })
  .then((addr) => console.log(`API listening on ${addr}`))
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
