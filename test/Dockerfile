FROM docker.io/library/node:22-trixie
RUN apt-get update -qq && apt-get install -y -qq --no-install-recommends xvfb xauth libgtk-3-0t64 libnss3 libasound2t64 libgbm1 libxtst6 libxss1 libnotify4 libsecret-1-0 xdg-utils dbus coturn openbox fonts-noto-core procps python3 >/dev/null && rm -rf /var/lib/apt/lists/*
