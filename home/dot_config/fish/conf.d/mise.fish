# Activate mise automatically on shell startup
if command -q mise
    # mise reports dotnet as missing unless this is set before it starts
    test -d $HOME/.dotnet; and set -gx DOTNET_ROOT $HOME/.dotnet
    mise activate fish | source
end
