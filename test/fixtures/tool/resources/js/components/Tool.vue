<template>
  <div class="fixture-tool">{{ label }} {{ count }}</div>
</template>

<script setup>
import { computed, ref } from 'vue'
import { Button } from 'laravel-nova-ui'
import { FormField } from 'laravel-nova'

const count = ref(0)
const label = computed(() => `${typeof Button}:${typeof FormField}`)
</script>

<style>
.fixture-tool { color: rebeccapurple; }
</style>
