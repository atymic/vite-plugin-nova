<template>
  <span>{{ value }}</span>
</template>

<script>
export default {
  props: ['field'],
  computed: {
    value() {
      return this.field.value
    },
  },
}
</script>
