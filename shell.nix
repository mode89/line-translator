{ pkgs ? import <nixpkgs> { } }:

pkgs.mkShellNoCC {
  packages = [ pkgs.nodejs ];

  # Keep Wrangler's npm-pinned workerd, but use Nix's dynamic loader.
  MINIFLARE_WORKERD_PATH = pkgs.writeShellScript "workerd" ''
    exec ${pkgs.stdenv.cc.bintools.dynamicLinker} \
      ${pkgs.lib.escapeShellArg (toString ./.)}/node_modules/.bin/workerd "$@"
  '';
}
