package net.rayzorben.mudengine;

/** A short line shown to the player, from any thread. */
interface Notice {
    void say(String line);
}
