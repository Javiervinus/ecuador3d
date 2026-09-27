/**
 * Worker que solo redirige: se publica con el nombre de una dirección vieja del proyecto para que
 * sus links sigan funcionando (ver docs/publicar.md). Conserva la ruta y la búsqueda, así que un
 * link compartido con ?lat=&lon= abre el mismo punto en la dirección nueva. `TARGET` (el origen
 * nuevo) llega como variable al publicar.
 */
export default {
  fetch(request: Request, env: { TARGET: string }): Response {
    const { pathname, search } = new URL(request.url);
    return Response.redirect(new URL(pathname + search, env.TARGET).toString(), 301);
  },
};
